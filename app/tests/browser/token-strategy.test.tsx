import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Login } from "@/paseo/account-contract";

import "@/style.css";

test("Accounts shows defaults, keeps unknown answers, and changes only a supported answer", async () => {
  document.documentElement.dataset.onePlace = "1";
  await page.viewport(390, 844);

  const { routeTree } = await import("@/routes");
  const { Rail, PhonePlaces } = await import("@/shell/rail");
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <div data-frame className="group/frame flex h-dvh flex-col bg-background text-foreground">
        <div className="flex min-h-0 flex-1">
          <Rail />
          <main className="flex min-w-0 flex-1 flex-col overflow-x-clip">
            <Outlet />
          </main>
        </div>
        <PhonePlaces />
      </div>
    ),
  });

  const { openMission } = await import("./mission-screen");
  const { loginsNow, strategyNow } = await import("./paseo-side");
  const stamp = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const login = (vendor: string, name: string, left: number | null, age: number): Login => ({
    key: vendor + name,
    name,
    harness: vendor,
    status: "notchecked",
    kind: "subscription",
    places: [
      {
        server: "home",
        serverName: "Loft",
        provider: vendor,
        signInLabel: name,
        enabled: true,
        signedIn: null,
        leads: 1,
        chats: 0,
      },
    ],
    room: { source: left === null ? "none" : "usage", left, at: stamp(age), resetsAt: "" },
  });

  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [
      login("claude", "ann@example.com", 12, 8),
      login("claude", "work@example.com", 83, 2880),
      login("codex", "ann@example.com", null, 0),
    ],
    servers: [{ server: "home", name: "Loft", note: "" }],
    note: "",
  };

  const { element, close, router } = await openMission("/accounts", { fill: true, missions: [] });
  const summary = () => element.querySelector<HTMLElement>("[data-strategy] summary");
  const shot = async (name: string, width: number) => {
    await document.fonts.ready;
    expect(element.scrollWidth).toBeLessThanOrEqual(width);
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/strategy-" + name + "-" + width + ".png" });
    }
  };
  const toggle = () => summary()?.click();
  const title = () => summary()?.textContent;
  try {
    await expect.poll(() => summary()?.textContent).toContain("Default");
    expect(title()).toContain("Most room · finish this turn · stay");
    toggle();
    const radio = (name: string) => page.getByRole("radio", { name, exact: false });
    await shot("defaults", 390);
    await expect.element(radio("The account with the most room, from my list")).toBeChecked();

    expect(element.querySelectorAll("[data-strategy] fieldset")).toHaveLength(3);
    expect(element.querySelector("[data-strategy]")?.textContent).toContain(
      "Which account should Mission try when tokens run out?",
    );
    expect(element.querySelector("[data-strategy]")?.textContent).toContain(
      "If work can move, when should it move?",
    );
    expect(element.querySelectorAll("[data-strategy] input")).toHaveLength(6);
    expect(element.querySelector("[data-strategy]")?.textContent).not.toMatch(
      /Ask me|Go back after/,
    );
    expect(strategyNow.changes).toHaveLength(0);

    await radio("Same kind of account first, then my list").click();
    await expect.element(radio("Same kind of account first, then my list")).toBeChecked();
    await radio("Stop and move at once").click();
    await expect
      .poll(() => summary()?.textContent)
      .toContain("Same kind first · try to move now · stay");
    expect(strategyNow.changes).toEqual([
      { key: "fallback", was: null, value: "same-family-first" },
      { key: "running", was: null, value: "interrupt" },
    ]);
    toggle();

    const revisit = async () => {
      await router.navigate({ to: "/accounts/manage" });
      await expect.poll(() => element.querySelector("[data-more]")).not.toBeNull();
      await router.navigate({ to: "/accounts" });
      await expect.poll(() => summary()?.textContent).toContain("When tokens run out");
    };

    strategyNow.current.recover = "stay";
    await revisit();
    for (const [width, height] of [
      [390, 844],
      [1400, 900],
    ] as const) {
      await page.viewport(width, height);
      expect(title()).toContain("Same kind first · try to move now · stay");
      await shot("accounts", width);
      toggle();
      await expect.element(radio("Stop and move at once")).toBeChecked();

      await shot("choices", width);
      toggle();
    }

    strategyNow.current.recover = "future";
    strategyNow.current.fallback = "ask";
    await revisit();
    expect(title()).toContain("future");
    toggle();
    await expect.element(radio("ask")).toBeDisabled();
    await expect.element(radio("future")).toBeChecked();
    await expect.element(radio("future")).toBeDisabled();
    expect(strategyNow.changes).toHaveLength(2);

    strategyNow.current.running = "after-turn";
    await radio("Finish this turn, then move").click();
    await expect.poll(() => element.textContent).toContain("changed");
    await expect.element(radio("Finish this turn, then move")).toBeChecked();

    // A successful write with a lost follow-up must leave no old choice on screen.
    strategyNow.failRead = true;
    await radio("Stop and move at once").click();
    await expect
      .poll(() => element.textContent)
      .toContain("Couldn’t read what happens when tokens run out");
    expect(strategyNow.current.running).toBe("interrupt");
    expect(summary()).toBeNull();

    const again = page.getByRole("button", { name: "Read again" });
    strategyNow.failRead = false;
    await again.click();
    await expect.poll(title).toContain("try to move now");
    expect(element.textContent).not.toContain("Couldn’t read what happens when tokens run out");

    // A second tab has since changed the choice.
    strategyNow.current.running = "after-turn";
    await again.click();
    await expect.poll(title).toContain("finish this turn");
  } finally {
    await close();
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});
