import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { Markdown } from "@/components/markdown";

import "@/style.css";

// A project's report opens with `mission board <project>` in a code fence: a row a mission, what waits on the human,
// then the other lists. tests/report-drift.test.ts runs the printer itself.

const fence = "```";

const board = [
  "acme · board · 12-25 05:00 UTC · 3 live leads",
  "  MISSION                  LEAD    DOER            GEN CTX          ROAD                           PROVEN LAST LINE",
  "  acme/zero-issues         aaaaaaa bbbbbbb initializing 2   45k/390k!    ███░░░░░░░░░ 3/12 ▶tx-root,tx… 1/3    9 h",
  "  acme/a-mission-with-a-v… eeeeeee -               1   99k/-        █████████████████████████████… 0/34   78 min",
  "  acme/no-road-yet         ddddddd -               1   3k/-         no road                        0/0    -",
  "",
  "Waits on you (1, the oldest first):",
  "  acme/zero-issues ask-top-bar · 10 h · no card: Where does the count go?",
  "No road yet: acme/no-road-yet",
  "a line of a form that is not known yet",
  "! = context at 80% of the window",
  "PROVEN = done legs with a run of the app or tests, of all done legs.",
].join("\n");

const draw = async (width: number, text: string) => {
  await page.viewport(width, 900);
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Markdown>{`${fence}\n${text}\n${fence}`}</Markdown>
      </ScopeProvider>,
    ),
  );

  const row = (name: string) => host.querySelector(`[data-board-row='${name}']`);
  return {
    host,
    text: (name: string) => row(name)?.textContent,
    // of how many legs the bar is; undefined: no bar
    bar: (name: string) =>
      row(name)?.querySelector("[role='progressbar']")?.getAttribute("aria-valuemax"),
    said: (name: string, part: string) => row(name)?.querySelector(`[data-${part}]`)?.textContent,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await scope.close();
    },
  };
};

test.each([390, 1280])(
  "a mission board fence draws a row a mission, and nothing is wider than it: %i",
  async (width) => {
    const { host, text, bar, said, close } = await draw(width, board);

    expect(host.querySelector("pre")).toBeNull();
    expect(host.querySelector("figcaption")?.textContent).toBe(
      "acme board · 12-25 05:00 UTC · 3 live leads",
    );
    const busy = "acme/zero-issues";
    expect(said(busy, "count")).toBe("3 of 12");
    expect(bar(busy)).toBe("12");
    expect(said(busy, "now")).toBe("now tx-root, tx…");
    expect(said(busy, "proven")).toBe("1 of 3 proven");
    expect(said(busy, "lead")).toBe("lead aaaaaaa · 45k · gen 2");
    expect(said(busy, "doer")).toBe("doer bbbbbbb initializing · 390k!");
    expect(said(busy, "near")).toBe("390k!");
    expect(said(busy, "last")).toBe("9 h");

    // the printer cuts a long bar: how many legs are done is known, of how many is not
    const cut = "acme/a-mission-with-a-v…";
    expect(bar(cut)).toBeUndefined();
    expect(text(cut)).toContain("34 legs done");
    expect(said(cut, "doer")).toBeUndefined();
    expect(text("acme/no-road-yet")).toContain("no road");

    const figure = host.querySelector("figure");
    expect(figure?.scrollWidth).toBe(figure?.clientWidth);
    await close();
  },
);

test("what waits on the human stands as asks; the other lists, and a line of no known form, as they were said", async () => {
  const { host, close } = await draw(1280, board);

  expect([...host.querySelectorAll("[data-waits-row]")].map((one) => one.textContent)).toEqual([
    "acme/zero-issues ask-top-bar 10 h · no cardWhere does the count go?",
  ]);
  expect(
    [...host.querySelectorAll("[data-board-part]")].slice(1).map((one) => one.textContent),
  ).toEqual([
    "No road yet: acme/no-road-yet",
    "a line of a form that is not known yet",
    "! = context at 80% of the window",
    "PROVEN = done legs with a run of the app or tests, of all done legs.",
  ]);
  await close();
});

test("a board of an old report, from before it had a doer, stays the code it was: its columns stand in line", async () => {
  const old = [
    "acme · board · 12-20 05:00 UTC · 1 live leads",
    "  MISSION                  LEAD    GEN CTX   ROAD                           PROVEN LAST LINE",
    "  acme/zero-issues         aaaaaaa 2   45k   ███░░░░░░░░░ 3/12 ▶tx-root     1/3    9 h",
    "",
    "Waits on you: nothing",
  ].join("\n");
  const { host, close } = await draw(1280, old);

  expect(host.querySelector("figure")).toBeNull();
  expect(host.querySelector("pre code")?.textContent?.trimEnd()).toBe(old);
  await close();
});

test("a text that only looks like a board stays code", async () => {
  const { host, close } = await draw(390, "a skate board · board · now");
  expect(host.querySelector("figure")).toBeNull();
  expect(host.querySelector("pre")).not.toBeNull();
  await close();
});
