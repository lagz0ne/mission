import { act } from "react";
import { expect, test } from "vite-plus/test";

import { answeredAt, leg, mission, openMission } from "./mission-screen";

// What waits on the human, and no more (the human, 12-25: "the current app's approval screen is quite useless ... it
// has a lot of redundants"): no question of a retired mission, and none that has its answer.

const retiredAt = "2026-12-12T10:00:00Z";

/** The asks on /asks, as "<project>/<slug> <leg>". */
const listed = (element: ParentNode) =>
  [...element.querySelectorAll("ul[aria-label='Asks'] [data-ask]")].map((one) =>
    one.getAttribute("data-ask"),
  );

const answer = async (within: ParentNode | null, text: string) => {
  const box = within?.querySelector("textarea");
  if (!box) throw new Error("no answer box");

  box.value = text;
  await act(async () => box.form?.requestSubmit());
};

test("a retired mission's question is not on Asks; a parked mission's stays; started again, it is back", async () => {
  const old = { ...mission("old", [leg("logo", "ask", "Which logo?")]), retired: retiredAt };
  // parked: no lead runs, and nothing retired it
  const parked = mission("parked", [leg("name", "ask", "Which name?")]);
  const { element, write, close } = await openMission("/asks", {
    missions: [old, parked],
    leads: {},
  });
  await expect.poll(() => listed(element), { timeout: 10_000 }).toContain("mission/parked name");
  expect(listed(element)).toEqual(["mission/parked name"]);

  // a new lead's first line ends the retire: its question waits on the human again
  await act(async () => write.set({ ...old, retired: "" }));
  await expect
    .poll(() => listed(element).toSorted())
    .toEqual(["mission/old logo", "mission/parked name"]);

  // retired, both: nothing waits, and the page says so
  await act(async () => {
    write.set(old);
    write.set({ ...parked, retired: retiredAt });
  });
  await expect.poll(() => element.textContent).toContain("No road waits on you.");
  expect(listed(element)).toEqual([]);

  await close();
});

test("a retired mission's own page keeps its question to read, and nothing there says it waits on you", async () => {
  const { element, close } = await openMission("/m/mission/old", {
    missions: [
      { ...mission("old", [leg("logo", "ask", "Which logo?")]), retired: retiredAt },
      mission("app", [leg("build", "now")]),
    ],
    leads: { old: "idle", app: "idle" },
    brief: "first",
  });
  const blocker = () => element.querySelector("section[aria-label='Blockers'] [data-ask='logo']");
  await expect.poll(() => blocker()?.textContent, { timeout: 10_000 }).toContain("Which logo?");
  expect(blocker()?.querySelector("[data-ask-leg]")?.className).not.toContain("text-signal-text");

  // over the composer: the question is there to open, not in red; the folded brief counts none
  const chip = element.querySelector("[data-ask-bar] [data-ask='logo'] button");
  expect(chip?.textContent).toContain("logo");
  expect(chip?.textContent).not.toContain("waits on you");
  expect(chip?.querySelector("[data-ask-leg]")?.className).not.toContain("text-signal-text");
  expect(element.querySelector("[data-brief-strip]")).not.toBeNull();
  expect(element.querySelector("[data-strip-asks]")).toBeNull();

  await close();
});

test("a question leaves Asks once it has its answer; asked again, it is back", async () => {
  const { element, write, answers, close } = await openMission("/asks", {
    missions: [
      mission("app", [leg("logo", "ask", "Which logo?"), leg("name", "ask", "Which name?")]),
      // answered from elsewhere: its lead has it, not the human
      mission("calm", [leg("tone", "ask", "Which tone?", { answered: answeredAt })]),
    ],
    leads: { app: "idle", calm: "idle" },
  });
  const ask = (name: string) => element.querySelector(`[data-ask='mission/app ${name}']`);
  await expect.poll(() => listed(element), { timeout: 10_000 }).toContain("mission/app logo");
  expect(listed(element)).toEqual(["mission/app logo", "mission/app name"]);

  await answer(ask("logo"), "The round one");
  await expect.poll(() => listed(element)).toEqual(["mission/app name"]);
  expect(answers).toEqual(["logo: The round one"]);

  await answer(ask("name"), "Mission");
  await expect.poll(() => element.textContent).toContain("No road waits on you.");

  const again = { ...leg("logo", "ask", "And its color?"), since: "2026-12-13T10:00:00Z" };
  await act(async () => write.set(mission("app", [again])));
  await expect.poll(() => ask("logo")?.textContent).toContain("And its color?");

  await close();
});

test("an answer that was not sent stays on Asks with its reason, and leaves once it is sent", async () => {
  const { element, close } = await openMission("/asks", {
    missions: [mission("app", [leg("logo", "ask", "Which logo?")])],
    leads: { app: "idle" },
  });
  const ask = () => element.querySelector("[data-ask='mission/app logo']");
  await expect.poll(ask, { timeout: 10_000 }).not.toBeNull();

  // a text that ends "unsent" fails, as a lead out of reach
  await answer(ask(), "The round one, unsent");
  await expect.poll(() => ask()?.textContent).toContain("On the leg; not sent");
  expect(ask()?.querySelector("textarea")?.value).toBe("The round one, unsent");

  await answer(ask(), "The round one");
  await expect.poll(ask).toBeNull();

  await close();
});
