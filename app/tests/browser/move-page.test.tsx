import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import type { MoveReply } from "@/paseo/move-contract";

import "@/style.css";
import { fakeBook, openAccounts, sizes } from "./accounts-place";

const mission = "mission/index";
const room = (left: number) => ({ left, at: new Date().toISOString() });

const row = {
  mission,
  server: "home",
  machine: "Studio",
  linked: false,
  reach: "Reachable",
  agent: "one",
  vendor: "Claude",
  model: "Opus",
  current: { profile: "claude", mark: "move:aaaaaaaaaaaa", name: "Ink", room: room(12) },
  choices: [
    { profile: "sky", mark: "move:bbbbbbbbbbbb", name: "Sky", room: room(68) },
    { profile: "rain", mark: "move:cccccccccccc", name: "Rain", room: room(44) },
  ],
  doers: [
    {
      vendor: "Codex",
      login: { profile: "oak", mark: "move:dddddddddddd", name: "Oak", room: room(36) },
      model: "GPT",
    },
  ],
  tools: ["Git", "Bun"],
};

const list: MoveReply = { kind: "list", rows: [row] };
const blocked = "The lead is in a turn. Check again when the turn ends.";
const unavailable = "This server's Mission can't check a move yet.";
const unanswered = "The check gave no answer. Try Check again.";
const machine = "Two Paseos run on this machine, so one lead can not be confirmed.";

function answer(
  ok: boolean,
  reason = { code: "running", message: blocked },
): Extract<MoveReply, { kind: "check" }> {
  return {
    kind: "check",
    answer: {
      version: 1,
      mission,
      part: "lead",
      from: ok ? "claude" : "",
      to: ok ? "sky" : "",
      canMove: ok,
      since: new Date().toISOString(),
      checkId: "a".repeat(64),
      stays: [
        {
          kind: "workspace",
          name: "This machine",
          why: "Files, services and container data stay on the same machine.",
        },
      ],
      checks: ok
        ? [
            { code: "agent", ok: true, message: "The lead is idle on this machine." },
            {
              code: "model",
              ok: true,
              message: "No recent session shows this model on that account yet.",
            },
            {
              code: "account",
              ok: true,
              message:
                "The lead can move to sky now, with 68% left. This holds only for this moment: the move itself looks again.",
            },
          ]
        : [{ ...reason, ok: false }],
    },
  };
}

const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
const text = () => dialog()?.textContent;
const title = () => dialog()?.querySelector('[data-slot="dialog-title"]')?.textContent;

const button = (word: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (one) => one.textContent?.includes(word) || one.getAttribute("aria-label") === word,
  );

const click = async (word: string) => {
  await expect.poll(() => button(word)).toBeTruthy();
  await page.elementLocator(button(word)!).click();
};

const entry = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) =>
    /^Check a move( · \d+ missions?)?$/.test(one.textContent ?? ""),
  );

async function open(selector: string, enabled = true) {
  document.documentElement.dataset.onePlace = "1";
  const { openMission, mission, leg } = await import("./mission-screen");
  const { moveNow } = await import("./paseo-side");

  let reads = 0;
  moveNow.read = async () => {
    reads++;
    return enabled ? list : null;
  };

  const one = await openMission("/m/mission/index", {
    fill: true,
    timelines: { "lead-index": [] },
    missions: [mission("index", [leg("one", "now")])],
    leads: { index: "idle" },
  });
  onTestFinished(async () => {
    await one.close();
    moveNow.read = async () => null;
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset.onePlace;
  });

  const hold = () => {
    if (selector === "actions") return reads;
    if (!document.querySelector('[role="menu"]')) {
      one.element.querySelector(selector)?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 38,
          clientY: 128,
        }),
      );
    }
    return reads;
  };

  if (selector === "actions") {
    await page.getByRole("button", { name: "Actions", exact: true }).click();
  }
  await expect.poll(hold, { interval: 200, timeout: 10000 }).toBeGreaterThan(0);
  if (enabled) {
    await expect.poll(() => entry()?.textContent).toBe("Check a move");
    await page.elementLocator(entry()!).click();
    await expect.poll(title).toBe("Check a move");
  }
  return moveNow;
}

const line = 'li[data-mission="mission/index"] a';

test("no menu entry before the command ships", async () => {
  await page.viewport(1400, 900);
  await open(line, false);
  expect(entry()).toBeUndefined();
});

for (const [w, h] of sizes) {
  test("Review from a mission at " + w, async () => {
    await page.viewport(w, h);
    const fake = await open(w === 390 ? "actions" : line);
    await click("Lead");

    let next: MoveReply = answer(true);
    const seen: unknown[] = [];
    fake.read = async (input) => {
      seen.push(input);
      return next;
    };
    await click("Sky");

    const shot = async (state: string, word: string) => {
      await expect.poll(text).toContain(word);
      expect(!!text()?.includes("Ready to move")).toBe(state === "ready");
      expect(button("Move")).toBeUndefined();
      const box = dialog()!;
      expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);

      if (import.meta.env.VITE_SHOT) {
        for (const tone of ["light", "dark"]) {
          document.documentElement.classList.toggle("dark", tone === "dark");
          await new Promise((resolve) => setTimeout(resolve, 320));
          await page.screenshot({
            path: "../../.shots/move-" + state + "-" + w + "-" + tone + ".png",
          });
        }
      }
    };

    await shot("ready", "Ready to move");
    expect(title()).toBe("Review");
    expect(text()).toContain("No recent session");

    next = answer(false);
    await click("Check again");
    await shot("blocked", blocked);

    next = { kind: "unsupported" };
    await click("Check again");
    await shot("unavailable", unavailable);
    next = { kind: "unanswered" };
    await click("Check again");
    await shot("unanswered", unanswered);
    expect(text()).not.toContain(unavailable);

    next = answer(false, { code: "host", message: machine });
    await click("Check again");
    await shot("machine", machine);
    expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe(machine);
    expect(text()?.split(machine)).toHaveLength(2);
    expect(dialog()?.querySelector(".lucide-check")).toBeNull();
    expect(seen).toEqual(
      Array(5).fill({
        kind: "check",
        mission: "mission/index",
        part: "lead",
        agent: "one",
        server: "home",
        from: "claude",
        fromMark: row.current.mark,
        toMark: row.choices[0]!.mark,
        to: "sky",
      }),
    );
  });
}

test("a refusal after an idle lead check shows the reason without partial ticks", async () => {
  await page.viewport(390, 844);
  const fake = await open("actions");
  await click("Lead");

  const message = "The new login was refused.";
  const no = answer(false, { code: "refused", message });
  no.answer.checks.unshift(answer(true).answer.checks[0]!);
  fake.read = async () => no;

  await click("Sky");
  await expect.poll(text).toContain(message);
  expect(text()).not.toContain("The lead is idle");
  expect(dialog()?.querySelector(".lucide-check")).toBeNull();
});

test("a late reply cannot replace the next choice from the project", async () => {
  await page.viewport(1400, 900);
  const fake = await open('[data-project-chat="mission"]');
  await click("mission / index");
  await click("Lead");

  const first = Promise.withResolvers<MoveReply>();
  fake.read = async (input) =>
    input.kind === "check" && input.to === "sky" ? first.promise : answer(false);
  await click("Sky");
  await expect.poll(text).toContain("Checking");
  await click("Back");
  await click("Rain");
  await expect.poll(text).toContain(blocked);

  first.resolve(answer(true));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(text()).toContain(blocked);
  expect(text()).not.toContain("Ready to move");
});

test.each(["1 mission", "2 missions"])("low account · %s", async (count) => {
  await page.viewport(390, 844);
  const book = fakeBook();
  book.logins[0]!.status = "low";
  book.logins[0]!.places[0]!.moveMark = row.current.mark;
  const one = await openAccounts({ book });
  const { moveNow } = await import("./paseo-side");
  onTestFinished(async () => {
    moveNow.read = async () => null;
    await one.close();
  });

  moveNow.read = async () => ({
    kind: "list",
    rows: [
      row,
      ...(count === "2 missions" ? [{ ...row, mission: "mission/second" }] : []),
      { ...row, mission: "mission/unrelated", server: "other" },
      { ...row, mission: "mission/reused", current: { ...row.current, mark: "move:eeeeeeeeeeee" } },
    ],
  });

  await expect.poll(() => one.main().textContent).toContain("12% left");
  await page.elementLocator(one.rowOf("12% left")).click({ button: "right" });
  await expect.poll(entry).toBeTruthy();
  expect(entry()?.textContent).toBe("Check a move · " + count);
  await page.elementLocator(entry()!).click();

  await expect.poll(text).toContain("mission / index");
  expect(title()).toBe("Check a move");
  expect(text()).not.toContain("unrelated");
  await click("mission / index");
  await expect.poll(text).toContain("Change Lead");
  expect(one.probed.count).toBe(0);
});

test.each(["hidden", "minute"])("freshness ends Ready on %s until a new check", async (why) => {
  await page.viewport(390, 844);
  const fake = await open("actions");
  await click("Lead");
  fake.read = async () => answer(true);

  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    button("Sky")!.click();
    await vi.advanceTimersByTimeAsync(100);
    await expect.poll(text).toContain("Ready to move");
    expect(text()).toContain("No recent session");

    if (why === "hidden") {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    } else {
      await vi.advanceTimersByTimeAsync(58000);
      expect(text()).toContain("Ready to move");
      await vi.advanceTimersByTimeAsync(2000);
    }
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
    vi.useRealTimers();
  }

  await expect.poll(text).toContain("This check is old. Check again.");
  expect(text()).not.toContain("Ready to move");
  expect(text()).not.toContain("No recent session");
  await click("Check again");
  await expect.poll(text).toContain("Ready to move");
});
