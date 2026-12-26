import { act } from "react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { fence, offered } from "./genui-mount";
import { genuis } from "./genui/bundles";
import { click, lead, leg, memoryStore, mission, openMission } from "./mission-screen";

const at = "2026-12-11T11:00:00Z";
const outside = "https://example.org/path";

function answer(url: string) {
  return [
    `[Reply](${url}) and ${url}`,
    "",
    fence,
    "acme/site · road · 12-25 05:00 UTC",
    "██████░░░  6 of 9 legs done · 0 proven by a run · now: build",
    "",
    `Road note ${url}`,
    `  ▶  build  [Build](${url})                      ◀ now`,
    `            Leg note ${url}`,
    "  ○  docs   The docs page",
    fence,
    "",
    fence + "ui",
    'Card("Terminal", [',
    ` Text("[Card text](${url})"),`,
    ` Button("Launch", OpenUrl("${url}")),`,
    ` Sources([{title:"Source",url:"${url}"}]),`,
    ` Entity("Shell","link",url:"${url}"),`,
    ` List([{title:"Row",action:OpenUrl("${url}")}]),`,
    ` Button("Outside",OpenUrl("${outside}")),`,
    ' Button("Schedules",OpenUrl("https://app.paseo.sh/schedules"))',
    "])",
    fence,
  ].join("\n");
}

const named = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLElement>("*")].findLast((one) => one.textContent?.trim() === label);

for (const width of [390, 1400]) {
  for (const server of ["srv-self", "srv-far"]) {
    const url = `https://app.paseo.sh/h/${server}/workspace/w1?open=terminal%3At1`;
    const target = `/terminals/t1?space=w1&host=${server}`;
    test.each(genuis)(
      `$version ${width} ${server}: chat, card, road and pin use the same terminal`,
      async (genui) => {
        await page.viewport(width, 844);
        const outsideTab = vi.spyOn(window, "open").mockReturnValue(null);
        onTestFinished(() => {
          vi.restoreAllMocks();
        });

        const screen = await openMission("/m/mission/app", {
          missions: [mission("app", [leg("build", "now")])],
          leads: { app: "idle" },
          timelines: {
            "lead-app": [
              {
                seqStart: 1,
                timestamp: at,
                item: { type: "user_message", messageId: "u1", text: `[Plain](${url}) and ${url}` },
              },
              {
                seqStart: 2,
                timestamp: at,
                item: { type: "assistant_message", text: answer(url) },
              },
            ],
          },
          store: memoryStore(),
          fill: true,
          daemon: offered(genui),
          pins: [
            {
              project: "mission",
              slug: "app",
              pins: [
                {
                  pin: "shell",
                  text: "Shell",
                  card: [fence + "ui", `Button("Pinned",OpenUrl("${url}"))`, fence].join("\n"),
                  leg: "",
                  by: "lead",
                  at,
                },
              ],
            },
          ],
        });
        onTestFinished(screen.close);

        const { element, router } = screen;
        await expect.poll(() => named(element, "Launch"), { timeout: 10000 }).toBeTruthy();
        const card = element.querySelector("[data-genui]") ?? element;
        const hrefs = (selector: string) =>
          [...element.querySelectorAll(selector)].map((a) => a.getAttribute("href"));
        expect
          .soft(
            hrefs("[data-chat-scroll] a:not([data-genui] a,[data-road-fence] a)"),
            "plain and bare",
          )
          .toEqual([target, target, target, target]);
        for (const selector of ["[data-note]", "[data-fence-leg] [data-said]", "[data-loose]"]) {
          expect.soft(hrefs(selector + " a"), selector).toContain(target);
        }
        expect.soft(hrefs("[data-genui] a"), "Sources and Entity").toEqual([target, target]);

        const pushed = vi.spyOn(router.history, "push").mockImplementation(() => undefined);
        await click(named(card, "Schedules"));
        await expect
          .poll(() => element.querySelector("[data-sonner-toast]")?.textContent)
          .toContain("Mission has no schedules screen");
        await click(named(card, "Outside"));

        for (const label of ["Card text", "Launch", "Row"]) {
          pushed.mockClear();
          await click(named(card, label));
          expect
            .soft(
              pushed.mock.calls.map((call) => call[0]),
              label,
            )
            .toEqual([target]);
        }

        await click(element.querySelector("[data-pin-chip] button"));
        await expect.poll(() => named(element, "Pinned")).toBeTruthy();
        pushed.mockClear();
        await click(named(element, "Pinned"));
        expect
          .soft(
            pushed.mock.calls.map((call) => call[0]),
            "pinned",
          )
          .toEqual([target]);

        expect.soft(outsideTab.mock.calls).toEqual([[outside, "_blank", "noopener,noreferrer"]]);
      },
    );

    test(`${width} ${server}: question and brief`, async () => {
      await page.viewport(width, 844);
      const screen = await openMission("/m/mission/app", {
        missions: [
          mission("app", [
            leg("build", "now", url),
            leg("run", "ask", `Open ${url} now? Pick: [yes](${url})`),
          ]),
        ],
        fill: true,
        store: memoryStore(),
      });
      onTestFinished(screen.close);
      await expect.poll(() => screen.element.querySelector("[data-leg-text]")).toBeTruthy();
      for (const selector of ["[data-leg-text]", "[data-ask-text]"]) {
        const node = screen.element.querySelector(selector);
        expect
          .soft(
            [...(node?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href")),
            selector,
          )
          .toEqual(selector === "[data-leg-text]" ? [target] : [target, target]);
      }
    });

    test.each(genuis)(
      `$version ${width} ${server}: Project card to terminal and Back`,
      async (genui) => {
        await page.viewport(width, 844);
        const outsideTab = vi.spyOn(window, "open").mockReturnValue(null);
        onTestFinished(() => outsideTab.mockRestore());
        const path = "/m/mission/reporter";
        const one = lead("lead-reporter", "reporter", "idle");
        const follows: string[] = [];
        const error = server === "srv-self" ? "Terminal not found" : "Server is offline";

        const screen = await openMission(path, {
          missions: [mission("reporter", [])],
          reporters: [
            { ...one, agent: { ...one.agent, metadata: { mission: { key: "mission/reporter" } } } },
          ],
          term: (id, listen, host) => {
            follows.push(host + " " + id);
            listen({ kind: "end", error });
            return () => undefined;
          },
          timelines: {
            "lead-reporter": [
              {
                seqStart: 1,
                timestamp: at,
                item: { type: "assistant_message", text: answer(url) },
              },
            ],
          },
          store: memoryStore(),
          fill: true,
          daemon: offered(genui),
        });
        onTestFinished(screen.close);

        const { element, router } = screen;
        await expect.poll(() => named(element, "Launch"), { timeout: 10000 }).toBeTruthy();
        expect(element.querySelector("[data-chat-scroll] a")?.getAttribute("href")).toBe(target);
        await click(named(element, "Launch"));
        expect(router.history.location.href).toBe(target);
        await expect
          .poll(() =>
            element.querySelector("[data-terminal-screen]")?.getAttribute("data-terminal-screen"),
          )
          .toBe("t1");
        await expect
          .poll(() => element.querySelector('[role="alert"]')?.textContent)
          .toContain(error);
        expect(follows).toEqual([server + " t1"]);

        await act(async () => router.history.back());
        await expect.poll(() => named(element, "Launch")).toBeTruthy();
        expect(router.history.location.href).toBe(path);
      },
    );
  }
}
