import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { expect, test } from "vite-plus/test";
import { cdp, commands, page } from "vite-plus/test/browser/context";

import { inspect } from "@/inspect";
import { inspectErrors } from "@/inspect/errors";
import { pictureOf } from "@/inspect/tab";

import { leg, mission, openMission } from "./mission-screen";

import "@/style.css";

// The copy bench (scripts/bench-copy.ts runs it; a plain test run skips it). A mission page with a chat of 400 lines on a
// fake daemon, at a desktop's size, is asked for a picture. Per run: the longest time the tab could take no turn (no
// tap, no frame) while it did its part, and that part's whole time; at the CPU's own speed and slowed 4x.

const on = Boolean(import.meta.env.VITE_COPY_BENCH);
const runs = Number(import.meta.env.VITE_COPY_BENCH_RUNS ?? 7);
const label = String(import.meta.env.VITE_COPY_BENCH_LABEL ?? "");
// the browser writes inside the project only (from its root): the runner copies it to its --out
const out = ".bench/copy-bench.json";

const words =
  "The list of missions loads first, then the numbers come in. I read `src/board/list.ts` and **two places** wait. ";

const long = `## A part

${words}

- one thing: ${words}
- another thing

\`\`\`ts
function go(x: number) {
  return x + 1;
}
\`\`\`

| a | b |
|---|---|
| 1 | 2 |
`;

/** A long chat: the human's words, the agent's replies in markdown, runs of tool calls. */
const said = (at: number) => {
  const reply = (text: string) => ({ type: "assistant_message", messageId: `m${at}`, text });
  const lines = [
    { type: "user_message", messageId: `u${at}`, text: `Look at part ${at}. ${words}` },
    ...[1, 2].map((one) => ({
      type: "tool_call",
      callId: `t${at}-${one}`,
      name: "Bash",
      status: "completed",
      error: null,
      detail: { type: "shell", command: `git log ${at}`, output: "ok" },
    })),
    reply(long),
    reply(words + words),
  ];
  return { seqStart: at + 1, timestamp: "2026-12-25T00:00:00Z", item: lines[at % lines.length] };
};

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

/** The longest gap between two turns the page could take while `work` ran, and its whole time, in ms. */
async function gaps(work: () => Promise<unknown>) {
  const seen = { last: performance.now(), blocked: 0, on: true };
  const beat = () => {
    const now = performance.now();
    seen.blocked = Math.max(seen.blocked, now - seen.last);
    seen.last = now;
    if (seen.on) setTimeout(beat, 0);
  };
  beat();

  const start = performance.now();
  const answer = await work();
  const whole = performance.now() - start;
  await new Promise((done) => setTimeout(done, 0));
  beat();
  seen.on = false;
  return { blocked: seen.blocked, whole, answer };
}

// the server's side: each piece is taken; the drawing is not part of the tab's work
const implement = {
  "inspect.piece": operation({
    label: "bench.copy.piece",
    input: inspect.api["inspect.piece"].input,
    run: () => ({ kind: "taken" as const }),
  }),
  "inspect.draw": operation({
    label: "bench.copy.draw",
    input: inspect.api["inspect.draw"].input,
    run: () => ({ kind: "none" as const, why: "the bench draws nothing" }),
  }),
  "inspect.answer": operation({
    label: "bench.copy.answer",
    input: inspect.api["inspect.answer"].input,
    run: () => ({ kind: "taken" as const }),
  }),
};

test.runIf(on)(
  "a picture of a page with a long chat: the longest time the tab takes no turn",
  async () => {
    await page.viewport(1331, 755);
    const chat = Array.from({ length: 400 }, (_, at) => said(at));
    const screen = await openMission("/m/mission/design", {
      missions: [mission("design", [leg("build", "now")])],
      leads: { design: "idle" },
      fill: true,
      timelines: { "lead-design": chat },
    });
    const rows = () => screen.element.querySelectorAll("[data-at]").length;
    await expect.poll(rows, { timeout: 40_000 }).toBeGreaterThan(150);
    await new Promise((done) => setTimeout(done, 2000));

    const tab = await createScope({
      capsules: [exits({ store: localStorage }), inspectErrors, inspect.api({ implement })],
    }).ready;
    const session = cdp();
    const all: Record<string, { blocked: number; whole: number }[]> = {};
    for (const cpu of [1, 4]) {
      await session.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      const list = [];
      // one run first, not counted
      for (let run = 0; run <= runs; run++) {
        const { answer, ...one } = await gaps(async () =>
          tab.run(pictureOf, { input: { filter: "" } }),
        );
        if (run === 0) console.info("copy", JSON.stringify(answer).slice(0, 300));
        else list.push(one);
        await new Promise((done) => setTimeout(done, 300));
      }
      all[cpu] = list;
    }
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    const medians = Object.fromEntries(
      Object.entries(all).map(([cpu, list]) => [
        cpu,
        {
          blocked: median(list.map((one) => one.blocked)),
          worst: Math.max(...list.map((one) => one.blocked)),
          whole: median(list.map((one) => one.whole)),
        },
      ]),
    );
    const elements = document.getElementsByTagName("*").length;
    const report = { label, at: new Date().toISOString(), runs, elements, medians, all };
    await commands.writeFile(out, JSON.stringify(report, null, 2));

    await tab.close();
    await screen.close();
  },
  1_800_000,
);
