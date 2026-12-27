import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Roll } from "@/paseo/updates";

import "@/style.css";

test("More shows release news while Accounts only shows a long failure or mismatched versions", async () => {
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
  const { updates } = await import("@/paseo/updates");
  const { updateNow } = await import("./paseo-side");
  const { element, router, server, close } = await openMission("/accounts", {
    fill: true,
    missions: [],
    calls: {
      getLastServerInfoMessage: () => ({ serverId: "local" }),
      getProvidersSnapshot: () => ({
        entries: [{ provider: "codex", status: "unavailable", enabled: true }],
      }),
      getDaemonConfig: () => ({ config: { providers: {} } }),
    },
  });
  const shot = async (name: string) => {
    await document.fonts.ready;
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/updates-" + name + ".png" });
    }
  };
  const trigger = () => element.querySelector<HTMLButtonElement>("[data-updates]");
  const attempt = Date.now();
  const installed = "2.1.359";
  const item = { name: "Claude Code", installed, checked: attempt };
  const place = { id: "local", name: "Studio", items: [item] };
  const set = server.controller(updates);
  const quiet = { attempt, home: place.id, places: [place], checking: false };
  try {
    set.set(quiet);
    await expect.poll(() => element.textContent).toContain("More");
    expect(trigger()).toBeNull();
    await shot("quiet");

    await router.navigate({ to: "/accounts/manage" });
    await expect.poll(() => trigger()?.textContent).toBe("Updates");
    await shot("more");
    expect(updateNow.calls).toBe(0);

    await router.navigate({ to: "/accounts" });

    const available = { ...item, out: "2.1.360" };
    const news = {
      ...quiet,
      places: [
        { ...place, items: [available] },
        { id: "other", name: "Loft", error: "Offline", failed: attempt, items: [] },
      ],
    };
    set.set(news);
    await expect.poll(() => element.textContent).toContain("More");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect.soft(trigger()).toBeNull();

    await router.navigate({ to: "/accounts/manage" });
    const end = () => trigger()?.querySelector<HTMLElement>("[data-end]");
    await expect.poll(() => end()?.textContent).toBe("Claude Code 2.1.360 is out");
    const summary = end();
    if (!summary) throw Error("Expected the release on More");
    expect(summary.className).toContain("text-muted-foreground");
    expect(summary.scrollWidth).toBe(summary.clientWidth);
    await shot("available");

    // The same release seen on a linked server is still one release.
    const other = { ...place, id: "other", name: "Loft", items: [available] };
    const releases = [
      available,
      { name: "Paseo server", out: "0.22.4" },
      { name: "Codex", out: "1.6.5" },
    ];
    set.set({ ...quiet, places: [{ ...place, items: releases }, other] });
    await expect.poll(() => end()?.textContent).toBe("3 are out");
    await shot("several");

    set.set(quiet);
    await expect.poll(() => trigger()?.textContent).toBe("Updates");
    expect(end()).toBeNull();
    await router.navigate({ to: "/accounts" });

    const mismatch = {
      name: "Paseo server",
      installed: "0.22.4",
      running: "0.22.3",
      checked: attempt,
    };
    const mixed = {
      ...news,
      places: [
        {
          ...place,
          items: [
            mismatch,
            available,
            { name: "Paseo client", installed: "0.22.3", checked: attempt },
            { name: "Codex", installed: "1.6.4", checked: attempt },
          ],
        },
        ...news.places.slice(1),
      ],
    };

    set.set(mixed);
    await expect.poll(() => trigger()?.textContent).toContain("versions differ");
    await shot("accounts");

    await page.getByRole("button", { name: /versions differ/ }).click();
    const sheet = () => document.querySelector<HTMLElement>("[data-updates-sheet]");
    const fits = () => expect(sheet()?.scrollWidth).toBe(sheet()?.clientWidth);
    await expect.poll(() => sheet()?.textContent).toContain("2.1.360 is out");
    expect(sheet()?.textContent).toContain("Offline");
    expect(sheet()?.textContent).not.toMatch(/unknown|App pin|Update now|restart/i);

    await expect.poll(() => sheet()?.getBoundingClientRect().left).toBe(0);
    await shot("sheet");

    const absent = { name: "Codex", absent: true };
    set.set({
      ...quiet,
      places: [
        { ...place, items: [mismatch, available, absent] },
        {
          ...other,
          name: place.name,
          items: [{ ...mismatch, running: mismatch.installed }, absent],
        },
      ],
    });
    const contents = () => sheet()?.textContent;
    await expect.poll(contents).not.toContain("Offline");
    expect.soft(contents()).not.toMatch(/Codex|Not installed/);
    expect(
      [...document.querySelectorAll("[data-updates-sheet] h3")].map((h) => h.textContent),
    ).toEqual(["Studio · This server", "Studio · Linked server"]);
    await shot("servers-390");
    set.set({
      ...quiet,
      places: [place, { ...place, id: "first-shared" }, { ...place, id: "second-shared" }],
    });
    await expect
      .poll(() =>
        [...document.querySelectorAll("[data-updates-sheet] h3")].map((h) => h.textContent),
      )
      .toEqual([
        "Studio · This server",
        "Studio · Linked server · t-shared",
        "Studio · Linked server · d-shared",
      ]);

    await page.getByRole("button", { name: "Check now" }).click();
    await expect.poll(() => updateNow.calls).toBe(1);
    set.set({ ...mixed, checking: true });
    await expect.poll(() => sheet()?.textContent).toContain("Checking");
    expect(sheet()?.textContent).not.toContain("Last check");
    fits();

    await shot("checking");
    set.set(quiet);
    await expect.poll(trigger).toBeNull();
    expect(sheet()).toBeTruthy();

    await page.getByRole("button", { name: "Close" }).click();

    const recent = { ...item, error: "Check failed", failed: attempt - 86400000 };
    set.set({ ...quiet, places: [{ ...place, items: [recent] }] });
    await expect.poll(() => sheet()).toBeNull();
    expect(trigger()).toBeNull();

    const failure = {
      ...item,
      checked: attempt - 3 * 86400000,
      error: "Check failed",
      failed: attempt - 2 * 86400000 - 1000,
    };
    set.set({ ...quiet, places: [{ ...place, items: [failure] }] });
    await expect.poll(() => trigger()?.textContent).toContain("Check failed");
    expect(trigger()?.className).toContain("destructive");
    await shot("failed");
    await page.getByRole("button", { name: /Check failed/ }).click();
    await expect.poll(() => sheet()?.textContent).toContain("Last checked");
    await expect.poll(() => sheet()?.getBoundingClientRect().left).toBe(0);
    await shot("failed-sheet");

    const codex = {
      name: "Codex",
      installed: "1.3.1",
      checked: attempt - 60000,
      issue: { stage: "inspect", reason: "timeout", elapsedMs: 20123 } as const,
      error: "Check failed",
      failed: attempt,
    };
    const checked = new Date(codex.checked).toLocaleString([], {
      dateStyle: "medium",
      timeStyle: "short",
    });
    set.set({ ...quiet, places: [{ ...place, items: [codex] }] });
    await expect.poll(contents).toContain("No answer in 20 s");
    expect(contents()).toContain("Installed version");
    expect(contents()).toContain("Last checked " + checked);
    expect(contents()).not.toContain("Check failed");
    fits();

    const denied = {
      ...codex,
      checked: undefined,
      previousCheck: codex.checked,
      issue: { stage: "lookup", reason: "denied", elapsedMs: 503 } as const,
    };
    set.set({ ...quiet, places: [{ ...place, items: [denied] }] });
    await expect.poll(contents).toContain("Release lookup");
    expect(contents()).toContain("Access denied");
    expect(contents()).not.toContain("No answer");
    expect(contents()).toContain("Last checked " + checked + " · previous version");

    const missed = { error: "Check failed", failed: attempt };
    set.set({
      ...quiet,
      ...missed,
      issue: { stage: "directory", reason: "timeout", elapsedMs: 5000 },
      places: [
        { ...place, ...missed, issue: { stage: "providers", reason: "invalid", elapsedMs: 4 } },
      ],
    });
    await expect.poll(contents).toContain("Server list · No answer in 5 s");
    expect(contents()).toContain("Provider list · Unreadable reply");
    fits();
    set.set({ ...quiet, places: [{ ...place, items: [item] }] });
    await expect.poll(contents).not.toContain("Unreadable reply");

    const rollItem = (roll: Roll) => ({
      ...item,
      installed: roll.installed ?? roll.previous,
      was: roll.installed ? roll.previous : undefined,
      out: roll.installed ? undefined : roll.target,
    });
    const status = async (state: Roll["state"], words: string, installed?: string) => {
      const roll: Roll = {
        state,
        reason: state === "unknown" ? "Couldn’t read a queue" : undefined,
        tool: "claude",
        server: "other",
        previous: "2.1.354",
        target: "2.1.358",
        at: attempt,
        installed,
      };
      const remote = rollItem(roll);
      set.set({
        ...quiet,
        home: "local",
        checking: state === "updating",
        places: [
          { ...place, items: [{ ...item, installed: roll.target }] },
          { ...other, items: [remote] },
        ],
        rolls: [roll],
      });

      const lines = () => sheet()?.querySelectorAll("[data-roll]");
      await expect.poll(() => lines()?.[0]?.textContent).toContain(words);
      expect(lines()).toHaveLength(1);
      expect(lines()?.[0]?.textContent).toContain("Claude Code");
      expect(lines()?.[0]?.className.includes("destructive")).toBe(state === "failed");

      fits();
      await shot("roll-" + state);
      if (state === "failed") {
        set.set({
          ...quiet,
          places: [place, { ...other, items: [{ ...remote, out: roll.target }] }],
          rolls: [{ ...roll, reason: "Permission denied" }],
        });
        await expect
          .poll(() => lines()?.[0]?.textContent)
          .toContain("Update failed · Permission denied · still 2.1.354");
        await expect.poll(contents).toContain("2.1.358 is out");
        fits();
        set.set({
          ...quiet,
          places: [place, { ...other, items: [{ name: item.name, was: roll.previous }] }],
          rolls: [{ ...roll, installed: undefined }],
        });
        await expect.poll(contents).toContain("Update failed · was 2.1.354");
        expect(contents()).not.toContain("Installed 2.1.354");

        set.set({ ...quiet, rolls: [roll] });
        await expect.poll(contents).toContain("Linked server unavailable");
        expect(contents()).toContain("Update failed");
        expect(contents()).toContain("2.1.354");
      }
    };
    await status("preview", "Would update Loft when idle");
    await status("wait", "2.1.358 is out · Waits for one good Claude Code chat on Mission’s Paseo");
    await status("proved", "Waiting for idle checks");
    const waiting: Roll = {
      state: "wait",
      tool: "codex",
      server: "other",
      previous: "0.179.0",
      target: "0.180.0",
    };
    set.set({
      ...quiet,
      places: [
        { ...place, items: [{ name: "Codex", installed: waiting.target, checked: attempt }] },
        { ...other, items: [{ ...rollItem(waiting), name: "Codex" }] },
      ],
      rolls: [waiting],
    });
    await expect.poll(contents).toContain("Waits for one good Codex chat on Mission’s Paseo");
    fits();
    for (const tone of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", tone === "dark");
      await shot("proof-" + tone);
    }
    document.documentElement.classList.remove("dark");

    await status("idle", "Waiting for a second idle check");
    await status("busy", "2.1.358 is tested here · waits for a job on Loft");
    expect.soft(contents()).not.toContain("2.1.358 is out");
    await status("updating", "Updating Loft");
    expect.soft(contents()).not.toContain("Checking…");
    const time = new Date(attempt).toLocaleTimeString([], { timeStyle: "short" });
    await status("updated", "Updated " + time + " · was 2.1.354", "2.1.358");
    await status(
      "untested",
      "Updated to 2.1.359 · Waits for one good Claude Code chat on Mission’s Paseo",
      "2.1.359",
    );
    await status("failed", "Update failed · still 2.1.354 · Check now to try again", "2.1.354");
    await status("held", "Updates paused");
    await status("unknown", "Couldn’t read a queue");
    await status("release", "Cannot confirm which version would install");

    await page.getByRole("button", { name: "Close" }).click();
    await router.navigate({ to: "/accounts/manage" });
    const failureRow: Roll = {
      server: "other",
      tool: "codex",
      previous: "1.0.0",
      target: "1.0.1",
      state: "failed",
    };
    set.set({ ...news, rolls: [failureRow] });
    await expect.poll(() => end()?.textContent).toBe("Update failed");
    expect(end()?.className).toContain("destructive");
    await shot("roll-more");
  } finally {
    await close();
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});
