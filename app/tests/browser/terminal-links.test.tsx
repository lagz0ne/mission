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

// The plugin needs an absolute URL. Test the same Mission link with and without a named host.
test.each(genuis)(
  "$version: a linked lead's card, question and road inherit its server",
  async (genui) => {
    await page.viewport(390, 844);
    const path = "/terminals/t1?space=w1";
    const url = location.origin + path;
    const namedHost = url + "&host=another";
    const link = `[Terminal](${path}) [Elsewhere](${path}&host=another)`;
    const text = [
      link,
      "",
      fence + "ui",
      "$x = 0",
      `Card("Shell", [Text("[Card](${url})"), Button("Go there",OpenUrl("${url}")),Button("Other", OpenUrl("${namedHost}")), Button("After",[Set($x,1),OpenUrl("${url}")])])`,
      fence,
    ].join("\n");

    const screen = await openMission("/m/mission/app", {
      missions: [mission("app", [leg("build", "now", link), leg("run", "ask", link)])],
      farLeads: { app: "idle" },
      fill: true,
      store: memoryStore(),
      daemon: offered(genui),
      timelines: {
        "far-app": [{ seqStart: 1, timestamp: at, item: { type: "assistant_message", text } }],
      },
    });
    onTestFinished(screen.close);
    const { element, router } = screen;
    await expect.poll(() => named(element, "Go there"), { timeout: 8000 }).toBeTruthy();
    await click(element.querySelector("[data-ask-bar] button"));
    const targets = [path + "&host=srv-far", path + "&host=another"];
    for (const part of [
      "[data-chat-scroll]",
      "[data-ask-panel] [data-ask-text]",
      "[data-brief] [data-ask-text]",
      '[data-leg="build"] [data-leg-text]',
    ]) {
      const row = element.querySelector(part);
      expect
        .soft(
          [...(row?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href")),
          part,
        )
        .toEqual(targets);
    }

    const pushed = vi.spyOn(router.history, "push").mockImplementation(() => undefined);
    onTestFinished(() => pushed.mockRestore());
    for (const label of ["Card", "Go there", "Other", "After"]) {
      pushed.mockClear();
      await click(named(element, label));
      expect
        .soft(
          pushed.mock.calls.map((call) => call[0]),
          label,
        )
        .toEqual([label === "Other" ? targets[1] : targets[0]]);
    }
  },
);

test("a phone road wraps only linked rows and refuses to guess the end of a cut address", async () => {
  await page.viewport(390, 844);
  const url = "https://app.paseo.sh/h/away/workspace/w1?open=terminal%3At1";
  const cut = url.slice(0, -10) + "…";
  const prefix = "This is a long explanation that takes more than a line before the link ";
  const text = [
    fence,
    "mission/app · road · 12-11 10:30 UTC",
    "██████░░░  6 of 9 legs done · 0 proven by a run · now: build",
    "",
    `  ▶  build    ${cut}        ◀ now`,
    `              · build.1      ${cut}    [no check]`,
    `  ○  stale    ${outside} ${cut}`,
    `  ○  edited    ${outside} [Terminal](${cut}`,
    `  ○  undated    ${cut}`,
    `  ○  two    ${outside} ${cut}`,
    `  ○  whole    ${prefix}[Terminal](${url})`,
    `              · whole.1      ${prefix}${url}    [no check]`,
    `  ○  plain    ${prefix} words`,
    fence,
  ].join("\n");
  const before = "2026-12-11T10:00:00Z";
  const next = url.replace("t1", "t2");
  const screen = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        { ...leg("build", "now", url), textAt: before },
        { ...leg("stale", "next", "Something else"), textAt: before },
        {
          ...leg("edited", "next", `${outside} [Terminal](${next})`),
          textAt: "2026-12-11T10:31:00Z",
        },
        leg("undated", "next", url),
        { ...leg("two", "next", `${outside} ${url} or ${next}`), textAt: before },
      ]),
    ],
    leads: { app: "idle" },
    fill: true,
    store: memoryStore(),
    timelines: {
      "lead-app": [{ seqStart: 1, timestamp: at, item: { type: "assistant_message", text } }],
    },
  });
  onTestFinished(screen.close);
  const row = (name: string, part = "[data-said]") =>
    screen.element.querySelector<HTMLElement>(`[data-fence-leg="${name}"] ${part}`);
  await expect.poll(() => row("whole")?.querySelector("a")).toBeTruthy();
  expect
    .soft(row("build")?.querySelector("a")?.getAttribute("href"))
    .toBe("/terminals/t1?space=w1&host=away");
  for (const name of ["stale", "edited", "two"]) {
    const node = row(name)!;
    expect
      .soft(
        [...node.querySelectorAll("a")].map((a) => a.getAttribute("href")),
        name,
      )
      .toEqual([outside]);
    expect
      .soft(node.textContent)
      .toBe(`${outside} ${name === "edited" ? "[Terminal](" : ""}${cut}`);
  }
  for (const node of [row("build", "[data-step]")!, row("undated")!]) {
    expect.soft(node.textContent).toContain(cut);
    expect.soft(node.querySelector("a")).toBeNull();
  }

  expect(getComputedStyle(row("plain")!).whiteSpace).toBe("nowrap");
  for (const node of [row("whole"), row("whole", "[data-step]")]) {
    const a = node?.querySelector("a");
    expect(a).toBeTruthy();
    const box = a!.parentElement!;
    expect.soft(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
    expect.soft(a!.getBoundingClientRect().right).toBeLessThanOrEqual(390);
  }
});

test("without a report time only the complete link before a cut address opens", async () => {
  const url = "https://app.paseo.sh/h/away/workspace/w1?open=terminal%3At1";
  const cut = url.slice(0, -10) + "…";
  const text = [
    fence,
    "mission/app · road · unknown",
    `  ▶  build    ${outside} ${cut}        ◀ now`,
    fence,
  ].join("\n");
  const screen = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        { ...leg("build", "now", `${outside} ${url}`), textAt: "2026-12-11T10:00:00Z" },
      ]),
    ],
    leads: { app: "idle" },
    fill: true,
    store: memoryStore(),
    timelines: {
      "lead-app": [{ seqStart: 1, timestamp: at, item: { type: "assistant_message", text } }],
    },
  });
  onTestFinished(screen.close);

  const said = () => screen.element.querySelector("[data-fence-leg=build] [data-said]");
  await expect.poll(said).toBeTruthy();
  expect([...said()!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([outside]);
  expect(said()?.textContent).toContain(cut);
});
