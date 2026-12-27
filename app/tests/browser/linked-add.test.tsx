import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { fakeBook, fakeLogin, openAccounts, sizes } from "./accounts-place";
import { addNow, loginsNow, pairNow } from "./paseo-side";

import "@/style.css";

const button = (name: string) => page.getByRole("button", { name, exact: true });

const pending = (tool: string) => ({
  ...fakeLogin(tool, "Team", null, 0),
  key: "away/" + tool + "-team",
  status: "off" as const,
  places: [
    {
      server: "away",
      serverName: "Studio",
      provider: tool + "-team",
      profileLabel: "Team",
      enabled: false,
      signedIn: null,
      pendingSignIn: true,
      leads: 0,
      chats: 0,
    },
  ],
});

const book = (sameName = false) => {
  const list = fakeBook();
  if (sameName) list.servers[0]!.name = "Studio";
  list.servers.push({ server: "away", name: "Studio", note: "" });
  return list;
};

async function shot(name: string, width: number) {
  if (!import.meta.env.VITE_SHOT) return;
  await document.fonts.ready;
  for (const theme of ["dark", "light"]) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations === 1)
        .map((a) => a.finished),
    );
    await page.screenshot({
      path: "../../.shots/linked-" + name + "-" + width + "-" + theme + ".png",
    });
  }
}

for (const [width, height] of sizes) {
  test("linked sign-in stays available after restart at " + width, async () => {
    await page.viewport(width, height);
    const list = book(true);
    list.logins.unshift(pending("claude"));
    pairNow.answer = () => ({ phase: "waiting", attempt: "test", message: "Getting the link…" });

    const one = await openAccounts({ book: list });
    try {
      await one.atList();
      await expect.poll(() => one.main().textContent).toContain("Not signed in yet");
      await one.tap(one.rowOf("Team"), "left");
      await expect.poll(() => one.main().textContent).toContain("Remove");

      expect(one.main().textContent).toContain("Not signed in yet");

      expect(one.main().textContent).not.toContain("Turn on");
      await shot("pending", width);

      await button("Sign in").click();
      await expect
        .poll(() => one.dialog()?.textContent)
        .toContain("Sign in to Team on Studio · Linked server");
      await button("Cancel").click();
    } finally {
      await one.close();
      delete pairNow.answer;
    }
  });
  for (const scenario of ["claude", "codex", "twins"] as const) {
    const tool = scenario === "twins" ? "claude" : scenario;
    const list = book(scenario === "claude");
    let notes = ["online", "online"];
    let title = "Team on Studio";

    if (scenario === "twins") {
      list.servers[1]!.targetDescription = "East";
      list.servers.push({ ...list.servers[1]!, server: "other", targetDescription: "West" });
      notes = ["online", "Linked server · East · online", "Linked server · West · online"];
      title += " · Linked server · East";
    } else {
      list.mission = "away";
      if (scenario === "claude") {
        notes = ["This server · online", "Mission's Paseo · online"];
        title += " · Mission's Paseo";
      }
    }

    test(
      "add " + scenario + " on a linked server and sign in without a terminal at " + width,
      async () => {
        await page.viewport(width, height);
        const login = pending(tool);
        const before = addNow.answer;
        let done = false;
        const started: string[] = [];

        const ids: unknown[] = [];
        const retry = width === 390 && tool === "claude";
        addNow.answer = (ask) => {
          ids.push(ask.requestId);
          if (retry && ids.length === 1) throw new Error("Lost reply");
          expect(ask.servers).toEqual(["away"]);
          if (tool === "claude") expect(ask.sameRules).toBe(scenario !== "twins");

          loginsNow.book = { ...list, logins: [login, ...list.logins] };
          return {
            kind: "added",
            servers: [
              { server: "away", name: "Studio", id: tool + "-team", state: "added", why: "" },
            ],
          };
        };

        pairNow.answer = ({ action, id, server }) => {
          if (action === "share") return { phase: "finished", message: "Signed in" };
          if (action === "start") started.push(server + "/" + id);
          if (action === "finish" || done) {
            loginsNow.book = {
              ...list,
              logins: [
                {
                  ...login,
                  status: "ready",
                  places: [
                    { ...login.places[0]!, enabled: true, pendingSignIn: false, signedIn: true },
                  ],
                },
                ...list.logins,
              ],
            };
            if (scenario === "claude") {
              return {
                phase: "finished",
                attempt: "test",
                message: "Signed in",
                sharing: "Settings weren’t shared because they contain a login.",
              };
            }
            return { phase: "finished", message: "Signed in" };
          }
          return {
            phase: "waiting",
            attempt: "test",
            message: "Getting the link…",
            url: "https://example.org/",
            ...(tool === "codex" ? { code: "FAKE-1234" } : {}),
          };
        };

        const one = await openAccounts({ book: list });
        const click = async (selector: string) =>
          page.elementLocator(document.querySelector<HTMLElement>(selector)!).click();
        const next = () => click("[data-next]");
        try {
          await one.atList();
          await click("[data-add-account]");
          await click("[data-choice='" + tool + "']");
          await next();
          await next();

          await expect
            .poll(() => !!document.querySelector("[data-server-pick='away'] input"))
            .toBe(true);

          const home = document.querySelector<HTMLInputElement>("[data-server-pick='home'] input");
          if (home?.checked) await page.elementLocator(home).click();
          const far = document.querySelector<HTMLInputElement>("[data-server-pick='away'] input")!;
          expect(far.disabled).toBe(false);
          const details = [...document.querySelectorAll("[data-server-pick]")].map(
            (row) => row.querySelector("span span:last-child")?.textContent,
          );
          expect.soft(details).toEqual(notes);
          await page.elementLocator(far).click();

          await page
            .elementLocator(document.querySelector<HTMLInputElement>("input[name=name]")!)
            .fill("Team");

          const chooseRules = async () => {
            const rules = document.querySelector<HTMLInputElement>("input[name=sameRules]");
            if (tool === "claude") {
              expect(rules?.checked).toBe(true);
              expect(one.dialog()?.textContent).toContain(
                "Same rules, skills and hooks as the first Claude on this server",
              );
              if (scenario === "twins") await page.elementLocator(rules!).click();
            } else expect(rules).toBeNull();
          };
          await chooseRules();
          await shot(scenario + "-pick", width);
          await next();

          if (retry) {
            await expect.poll(() => one.dialog()?.textContent).toContain("Connection lost");
            await next();
            await expect.poll(() => ids).toEqual([expect.any(String), ids[0]]);
          }
          await expect.poll(() => started).toEqual(["away/" + tool + "-team"]);

          await expect.poll(() => one.dialog()?.textContent).toContain("Open the sign-in page");
          expect(one.dialog()?.textContent).toContain(title);

          await shot(scenario + "-link", width);

          if (tool === "claude") {
            await page.getByLabelText("Paste the code").fill("fake-answer");
            await button("Finish").click();
          } else {
            expect(
              document.querySelector<HTMLInputElement>("[aria-label='Device code']")?.value,
            ).toBe("FAKE-1234");
            done = true;
          }

          await expect.poll(() => one.dialog()?.textContent).toContain("Signed in");

          const retrySharing = async () => {
            if (scenario === "claude") {
              expect(one.dialog()?.textContent).toContain("Settings weren’t shared");
              await shot("sharing", width);
              await button("Try again").click();
              await expect
                .poll(() => one.dialog()?.textContent)
                .not.toContain("Settings weren’t shared");
              expect(started).toHaveLength(1);
            }
          };
          await retrySharing();
          await button("Done").click();

          await expect.poll(() => one.rowOf("Team").textContent).toContain("Signed in");

          await shot(tool + "-done", width);
        } finally {
          await one.close();
          addNow.answer = before;
          delete pairNow.answer;
        }
      },
    );
  }
}
