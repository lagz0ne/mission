import { makeTestClock } from "@tinkered/core/testing";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import type { FirstStatus, FirstView } from "@/board/contract";

import { firstSide } from "./first-doer";
import { click, memoryStore, mission, named, openMission } from "./mission-screen";

import "@/style.css";

// Contract v1: Mission itself starts the first doer of a new mission; the app shows how far it is, over the message box.
// Each reason shows by its own words, also one this app does not know. The moves are the ones the status allows.

const since = "2026-12-25T07:00:00Z";

const status = (part: Partial<FirstStatus>): FirstView => ({
  kind: "read",
  status: {
    state: "pending",
    reason: null,
    requestId: "r1",
    revision: 1,
    canRetry: false,
    canCancel: false,
    canRelease: false,
    since,
    stale: false,
    ...part,
  },
});

type Moved = { move: string; request: string; revision: number };

/** The mission's page with that first doer; `now` changes what the server reads, `refuse` what a move is told. */
async function show(
  view: FirstView,
  late = 1000,
  size: [number, number] = [1280, 800],
  onRead: () => void = () => undefined,
) {
  await browser.viewport(...size);

  const at = { view, refuse: "", next: undefined as FirstView | undefined };
  const moves: Moved[] = [];
  const clock = makeTestClock({ now: Date.parse(since) + late });
  const page = await openMission("/m/mission/pair", {
    missions: [mission("pair", [])],
    leads: { pair: "idle" },
    clock,
    store: memoryStore(),
    fill: true,
    timelines: {
      "lead-pair": [
        {
          seqStart: 1,
          timestamp: since,
          item: { type: "assistant_message", text: "I write the mission page first." },
        },
      ],
    },
    firstDoer: firstSide(
      () => {
        onRead();
        return at.view;
      },
      (asked) => {
        moves.push(asked);
        if (!at.refuse && at.next) at.view = at.next;
        return at.refuse;
      },
    ),
  });
  onTestFinished(page.close);

  const bar = () => page.element.querySelector<HTMLElement>("[data-first-doer]");
  return {
    ...page,
    at,
    moves,
    clock,
    bar,
    words: () => bar()?.querySelector("[role=status]")?.textContent ?? "",
    buttons: () => [...(bar()?.querySelectorAll("button") ?? [])].map((one) => one.textContent),
  };
}

const all = { canRetry: true, canCancel: true };

test.each<[string, Partial<FirstStatus>, string, string[]]>([
  [
    "launch_refused",
    {
      state: "blocked",
      ...all,
      reason: { code: "launch_refused", message: "Paseo said no: no such model." },
    },
    "The doer did not startPaseo said no: no such model.",
    ["Retry", "Cancel the start"],
  ],
  [
    "released_unknown: Retry only, also when the status would let it be cancelled",
    {
      state: "blocked",
      ...all,
      reason: { code: "released_unknown", message: "The first launch was released." },
    },
    "The doer did not startThe first launch was released.",
    ["Retry"],
  ],
  [
    "late_doer on a confirmed request",
    { state: "confirmed", reason: { code: "late_doer", message: "A second doer came: ab01234." } },
    "The doer startedA second doer came: ab01234.",
    [],
  ],
  [
    "late_doer on a cancelled request",
    {
      state: "cancelled",
      reason: { code: "late_doer", message: "A doer came after the cancel: ab01234." },
    },
    "The start of the doer is overA doer came after the cancel: ab01234.",
    [],
  ],
  [
    "doer_gone",
    {
      state: "blocked",
      canRetry: true,
      reason: { code: "doer_gone", message: "The doer is gone." },
    },
    "The doer did not startThe doer is gone.",
    ["Retry"],
  ],
  [
    "a code the app does not know",
    { state: "blocked", reason: { code: "moon_phase", message: "The moon is wrong." } },
    "The doer did not startThe moon is wrong.",
    [],
  ],
  [
    "a code with no words",
    { state: "blocked", reason: { code: "moon_phase", message: "  " } },
    "The doer did not startMission gave no words for moon_phase.",
    [],
  ],
  [
    "a state the app does not know",
    { state: "paused", reason: { code: "x", message: "Paused by the controller." } },
    "The first doer: pausedPaused by the controller.",
    [],
  ],
  [
    "the last that is known",
    { stale: true },
    "Mission starts the doerThis is the last that is known. Its server or Mission's controller does not answer.",
    [],
  ],
])("%s shows by its own words, with the moves it allows", async (_name, part, words, buttons) => {
  const ui = await show(status(part));
  await expect.poll(ui.words, { timeout: 10_000 }).toBe(words);
  expect(ui.buttons()).toEqual(buttons);
});

test.each<[string, FirstView]>([
  ["no request of Mission's own", { kind: "none" }],
  ["a doer that is there", status({ state: "confirmed" })],
  ["a request that is over", status({ state: "cancelled" })],
  ["an older command, the request over", { kind: "unread", open: false, why: "An older command." }],
])("%s: nothing shows, and Actions can start a doer", async (_name, view) => {
  const ui = await show(view);
  await expect.poll(() => named(ui.element, "Actions"), { timeout: 10_000 }).toBeDefined();
  await click(named(ui.element, "Actions"));
  await expect.poll(() => named(document.body, "Start a doer")).toBeDefined();
  expect(ui.bar()).toBeNull();
});

test.each<[string, FirstView, string]>([
  ["starting", status({}), "Mission starts the doer."],
  [
    "blocked",
    status({ state: "blocked", reason: { code: "launch_refused", message: "No." } }),
    "The first doer did not start. See over the message box.",
  ],
  [
    "not shown by an older command",
    { kind: "unread", open: true, why: "The mission command here is older." },
    "Mission starts the doer.",
  ],
])(
  "while the request is %s, Actions starts no second doer and says why",
  async (_name, view, off) => {
    const ui = await show(view);
    await expect.poll(ui.bar, { timeout: 10_000 }).not.toBeNull();

    await click(named(ui.element, "Actions"));
    await expect
      .poll(() => document.querySelector("[data-doer-off]")?.textContent, { timeout: 10_000 })
      .toBe(off);
    expect(named(document.body, "Start a doer")).toBeUndefined();
    expect(ui.doerRan).toEqual([]);
  },
);

test("a start that takes over 90 s says so, also right after a reload", async () => {
  const ui = await show(status({ canCancel: true }), 60_000);
  await expect.poll(ui.words, { timeout: 10_000 }).toBe("Mission starts the doer");
  expect(ui.buttons()).toEqual(["Cancel the start"]);

  await ui.clock.advance(31_000);
  await expect.poll(ui.words, { timeout: 10_000 }).toBe("The doer is still starting");
  expect(ui.doerRan).toEqual([]);

  const again = await show(status({}), 91_000);
  await expect.poll(again.words, { timeout: 10_000 }).toBe("The doer is still starting");
});

test("Release warns first; then only Retry is offered, never Cancel", async () => {
  const open = { state: "blocked", reason: { code: "launch_unknown", message: "No answer." } };
  const ui = await show(status({ ...open, revision: 4, canRelease: true }));
  await expect.poll(ui.buttons, { timeout: 10_000 }).toEqual(["Release"]);

  await click(named(ui.element, "Release"));
  expect(ui.bar()?.textContent).toContain(
    "The original doer could still appear. Releasing may create a duplicate if you retry.",
  );
  expect(ui.moves).toEqual([]);

  await click(named(ui.element, "Keep waiting"));
  expect(ui.buttons()).toEqual(["Release"]);

  ui.at.next = status({
    ...all,
    state: "blocked",
    revision: 5,
    reason: { code: "released_unknown", message: "Released." },
  });
  await click(named(ui.element, "Release"));
  await click(named(ui.element, "Release anyway"));
  await expect.poll(ui.buttons).toEqual(["Retry"]);
  expect(ui.moves).toEqual([{ move: "release", request: "r1", revision: 4 }]);
  expect(ui.bar()?.textContent).not.toContain("could still appear");
});

test("a request that is over, with an older launch that may still make a doer: Release is there, and Actions says why it waits", async () => {
  const ui = await show(status({ state: "cancelled", revision: 7, canRelease: true }));
  await expect.poll(ui.buttons, { timeout: 10_000 }).toEqual(["Release"]);
  expect(ui.words()).toBe(
    "The start of the doer is overAn earlier launch may still make a doer. Until then no other doer starts.",
  );

  await click(named(ui.element, "Actions"));
  await expect
    .poll(() => document.querySelector("[data-doer-off]")?.textContent, { timeout: 10_000 })
    .toBe("An earlier launch may still make a doer. See over the message box.");
  await click(named(ui.element, "Actions"));

  // released: nothing holds the place any more, so nothing shows
  ui.at.next = status({ state: "cancelled", revision: 8 });
  await click(named(ui.element, "Release"));
  await click(named(ui.element, "Release anyway"));
  await expect.poll(ui.bar).toBeNull();
  expect(ui.moves).toEqual([{ move: "release", request: "r1", revision: 7 }]);
});

test("a first read that fails is read again: a blocked first doer comes to light", async () => {
  const no = { code: "launch_refused", message: "No such model." };
  let down = true;
  let reads = 0;
  const ui = await show(status({ state: "blocked", reason: no }), 1000, [1280, 800], () => {
    reads += 1;
    if (down) throw new Error("the server starts again");
  });
  await expect.poll(() => reads, { timeout: 10_000 }).toBe(1);
  expect(ui.bar()).toBeNull();

  down = false;
  await expect.poll(ui.words, { timeout: 14_000 }).toBe("The doer did not startNo such model.");
}, 40_000);

test("a move that is refused says why, and the page shows what is true now", async () => {
  const no = { code: "launch_refused", message: "No such model." };
  const ui = await show(status({ ...all, state: "blocked", reason: no }));
  await expect.poll(ui.buttons, { timeout: 10_000 }).toEqual(["Retry", "Cancel the start"]);

  ui.at.refuse = "The request changed. Look again.";
  ui.at.view = status({ revision: 2 });
  await click(named(ui.element, "Retry"));

  await expect.poll(() => ui.bar()?.querySelector("[role=alert]")?.textContent).toBe(ui.at.refuse);
  expect(ui.words()).toBe("Mission starts the doer");
  expect(ui.moves).toEqual([{ move: "retry", request: "r1", revision: 1 }]);
});

const long = "Paseo refused the launch: the model claude-opus-5-6 is not offered by this account.";

/** The words end over the message box and in the view; on a phone each button is easy to hit. */
function fits(bar: HTMLElement | null, field: HTMLElement | null, width: number) {
  if (!bar || !field) throw new Error("no first doer or no message box");

  const box = bar.getBoundingClientRect();
  expect(box.right).toBeLessThanOrEqual(width);
  expect(box.bottom).toBeLessThanOrEqual(field.getBoundingClientRect().top);
  const heights = [...bar.querySelectorAll("button")].map(
    (one) => one.getBoundingClientRect().height,
  );
  expect(Math.min(44, ...heights)).toBeGreaterThanOrEqual(width < 1024 ? 44 : 24);
}

const picture = async (name: string, width: number) => {
  if (!import.meta.env.VITE_SHOT) return;
  await browser.screenshot({ path: `../../.shots/first-doer-${name}-${width}.png` });
};

test.each([
  [390, 844],
  [1280, 800],
])("at %i px each state fits its column, over the message box", async (width, height) => {
  const no = { code: "launch_refused", message: long };
  const released = {
    code: "released_unknown",
    message: "The first launch was released. Its outcome is not known.",
  };
  const shots: [string, FirstView, number][] = [
    ["starting", status({ canCancel: true }), 1000],
    ["still-starting", status({ canCancel: true, canRelease: true }), 95_000],
    ["refused", status({ ...all, state: "blocked", reason: no }), 1000],
    ["released", status({ ...all, state: "blocked", reason: released }), 1000],
    [
      "late-doer",
      status({
        state: "confirmed",
        reason: {
          code: "late_doer",
          message: "A second doer came later: ab01234. Stop one of them in Actions.",
        },
      }),
      1000,
    ],
    ["stale", status({ stale: true }), 1000],
  ];
  for (const [name, view, late] of shots) {
    const ui = await show(view, late, [width, height]);
    await expect.poll(ui.bar, { timeout: 10_000 }).not.toBeNull();

    fits(ui.bar(), ui.element.querySelector("textarea"), width);
    await picture(name, width);
    if (name === "still-starting") {
      await click(named(ui.element, "Release"));
      fits(ui.bar(), ui.element.querySelector("textarea"), width);
      await picture("release", width);
    }
    await ui.close();
  }
});
