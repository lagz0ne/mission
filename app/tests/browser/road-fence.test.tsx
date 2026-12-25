import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { Markdown } from "@/components/markdown";

import { crewRoads, reviewerRoad } from "./crew-road";
import { shortRoads } from "./short-road";

import "@/style.css";

// A lead's report opens with `mission road` in a code fence. Mission draws it as its own road (the human, 12-14: "given
// we control the output of mission ascii, are we able to magically convert that onto things that'll be renderered
// correctly on OUR ui"): the mission's key and when, how far as a bar, a line a leg with its state; the legend goes,
// the icons say it. Any other fence stays code.

const fence = "```";

const road = [
  "acme/site · road · 12-14 02:46 UTC",
  "████████░░  8 of 10 legs done · 6 proven by a run · 1 your word · now: build · waits on you: logo",
  "",
  "  ✔  … 5 more done legs (mission road acme/site --all)",
  "  ▶  build        Build the pages from the new data                    ◀ now",
  "                  · build.1      the list page renders                     [behavior, not run]",
  "  ✔☺ copy         The copy, as the human wrote it",
  "  ✔? ship         Ship it",
  "  ?  logo         ◀ waits on you · asked 2h ago",
  "                  Which logo? I pick the round one: it reads at 16 px.",
  "  ○  docs         The docs page",
  "  ◎  end          Done when, in docs/missions/site.md",
  "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word",
].join("\n");

// in a scope, as in the app: an ask's question under a leg reads through askText (src/board/ask-view.tsx)
const draw = async (text: string) => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Markdown>{text}</Markdown>
      </ScopeProvider>,
    ),
  );
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await scope.close();
    },
  };
};

test("a road says its mission's agents: the doers counted, the ones not registered marked, each command whole to copy", async () => {
  const { host, close } = await draw(`${fence}\n${crewRoads[0]}\n${fence}`);
  const crew = host.querySelector("[data-crew]") ?? expect.fail("no agents");
  const all = (selector: string) => [...crew.querySelectorAll<HTMLElement>(selector)];

  for (const width of [390, 1280]) {
    await page.viewport(width, 844);
    expect(all("[data-doers]").map((one) => one.textContent)).toEqual(["4 of 5"]);
    expect(all("[data-hand]").map((one) => one.textContent)).toEqual([
      "bbbbbbbrunning, home",
      "cccccccat rest, hosta on site-d2",
      "fffffffhost hostb lost, on site-d3",
      "eeeeeeestarting, home",
      'dddddddrunning, hosta, "builder tests, the second · half", made by ccccccc',
      "9999999host hostb lost, made by aaaaaaa, to be closed when its host answers",
    ]);
    expect(all("[data-stray]").length).toBe(2);

    // all of it is in the fence, no word cut
    for (const one of all("[data-hand] span, code, button")) {
      expect(one.scrollWidth - one.offsetWidth).toBeLessThanOrEqual(0);
      expect(one.getBoundingClientRect().right).toBeLessThanOrEqual(
        crew.getBoundingClientRect().right,
      );
    }
  }

  // a command goes to the clipboard as it is run, without the word before it
  const copied: string[] = [];
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    copied.push(text);
  });
  for (const one of all("button")) await act(async () => one.click());
  vi.restoreAllMocks();
  expect(copied).toEqual([
    'mission doer adopt acme/site "<why>" --id ddddddd',
    'mission doer close acme/site "<why>" --id ddddddd',
  ]);
  await close();
});

test.each([390, 1280])(
  "a road says the mission's reviewer under its doers, and what the lead runs when its place is lost: %i",
  async (width) => {
    await page.viewport(width, 844);
    const { host, close } = await draw(`${fence}\n${reviewerRoad}\n${fence}`);
    const crew = host.querySelector("[data-crew]") ?? expect.fail("no agents");

    expect(host.querySelector("[data-note]")).toBeNull();
    expect([...crew.children].slice(0, 4).map((one) => one.textContent)).toEqual([
      "doers1 of 5",
      "bbbbbbbrunning, home",
      "reviewer",
      "2222222running, hosta",
    ]);
    const torn = crew.querySelector<HTMLElement>("[data-torn]") ?? expect.fail("not said");
    expect(torn.textContent).toContain('mission doer start acme/site "<brief>" --reviewer');
    expect(torn.scrollWidth).toBeLessThanOrEqual(torn.clientWidth);

    if (import.meta.env.VITE_SHOT) {
      const figure = host.querySelector("figure");
      const path = `__shots__/reviewer-${width}.png`;
      if (figure) await page.screenshot({ path, element: figure });
    }
    await close();
  },
);

test("a mission road fence draws as Mission's road: the key and when, the bar, a line a leg with its state; no legend", async () => {
  const { host, close } = await draw(
    `The report.\n\n${fence}\n${road}\n${fence}\n\nWAITING: human - logo`,
  );
  // a part of the road: its text, or one of its attributes
  const at = (selector: string, name = "") => {
    const node = host.querySelector(`figure[data-road-fence] ${selector}`);
    return name ? node?.getAttribute(name) : node?.textContent;
  };

  expect(host.querySelector("pre")).toBeNull();
  expect(at("figcaption")).toBe("acme/site road · 12-14 02:46 UTC");
  expect(at("[role='progressbar']", "aria-valuenow")).toBe("8");
  expect(at("[role='progressbar']", "aria-valuemax")).toBe("10");
  expect(at("[role='progressbar'] div", "style")).toBe("width: 80%;");
  expect(at("[data-tally]")).toBe(
    "6 proven by a run · 1 your word · now: build · waits on you: logo",
  );

  const legs = [...host.querySelectorAll("[data-fence-leg]")].map((one) => [
    one.getAttribute("data-fence-leg"),
    one.getAttribute("data-state"),
  ]);
  expect(legs).toEqual([
    ["…", "done"],
    ["build", "now"],
    ["copy", "done"],
    ["ship", "done"],
    ["logo", "ask"],
    ["docs", "next"],
    ["end", "end"],
  ]);
  expect(at("[data-fence-leg='…']")).toBe("5 more done legs");
  expect(at("[data-fence-leg='build'] [data-said]")).toBe("Build the pages from the new data");
  expect(at("[data-fence-leg='build'] [data-now]")).toBe("now");
  expect(at("[data-fence-leg='build'] [data-step]")).toBe(
    "build.1the list page rendersbehavior, not run",
  );
  expect(at("[data-fence-leg='copy']", "title")).toBe("the human's word");
  expect(at("[data-fence-leg='ship']", "title")).toBe("done, no run proves it");
  expect(at("[data-fence-leg='logo'] [data-said]")).toBe("waits on you · asked 2h ago");
  expect(at("[data-fence-leg='logo'] [data-asked]")).toBe(
    "Which logo? I pick the round one: it reads at 16 px.",
  );
  expect(at("")).not.toContain("✔ = a run passed");
  expect(host.textContent).toContain("WAITING: human - logo");

  await close();
});

// Depth (12-14): legs under a leg print on a rail between a fork and a merge; the fence draws them as a branch of the
// trunk, with the parent's tally, what a leg waits on and what it holds.
const tree = [
  "acme/site · road · 12-14 04:10 UTC",
  "███░░░░░  3 of 8 legs done · 0 proven by a run · now: brief, tint · waits on you: look",
  "",
  "  ✔? ledger            a1b2c3d: mission leg takes --under",
  "  ▶  brief             the brief as a git tree · 1 of 3                ◀ now",
  "                       blocks: fence (next)",
  "  ├─╮",
  "  │ ✔? groups          c3d4e5f: Blockers, In progress, Finished",
  "  │ ▶  tint            each icon tinted in its own hue             ◀ now",
  "  │                    · tint.1       the chats test fails before               [behavior, not run]",
  "  │ ?  look            ◀ waits on you",
  "  │                    rails or an indented tree? pick: rails",
  "  ├─╯",
  "  ○  fence             the chat road block draws the rails · ⊘ waits on brief",
  "  ◎  end               Done when, in docs/missions/site.md",
  "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word",
].join("\n");

test("a road with legs under a leg draws a branch off the trunk: the parent's tally, the legs on the branch, waits and blocks", async () => {
  const { host, close } = await draw(`${fence}\n${tree}\n${fence}`);
  const at = (selector: string) =>
    host.querySelector(`figure[data-road-fence] ${selector}`)?.textContent;

  const top = [...host.querySelectorAll("[role='list'] > [data-fence-leg]")].map((one) =>
    one.getAttribute("data-fence-leg"),
  );
  expect(top).toEqual(["ledger", "brief", "fence", "end"]);
  const branch = [...host.querySelectorAll("[data-branch] > [data-fence-leg]")].map((one) => [
    one.getAttribute("data-fence-leg"),
    one.getAttribute("data-state"),
  ]);
  expect(branch).toEqual([
    ["groups", "done"],
    ["tint", "now"],
    ["look", "ask"],
  ]);
  expect(
    host.querySelector("[data-branch]")?.previousElementSibling?.getAttribute("data-fence-leg"),
  ).toBe("brief");
  expect(at("[data-fence-leg='brief'] [data-said]")).toBe("the brief as a git tree");
  expect(at("[data-fence-leg='brief'] [data-tally-branch]")).toBe("1 of 3");
  expect(at("[data-fence-leg='brief'] [data-holds='blocks']")).toBe("blocks: fence (next)");
  expect(at("[data-fence-leg='tint'] [data-step]")).toBe(
    "tint.1the chats test fails beforebehavior, not run",
  );
  // the question, then the pick a row of its own (the human, 12-16: no line break between question and pick)
  expect(at("[data-fence-leg='look'] [data-asked] [data-ask-text] p")).toBe(
    "rails or an indented tree?",
  );
  expect(at("[data-fence-leg='look'] [data-asked] dt[data-pick]")).toBe("pick");
  expect(at("[data-fence-leg='look'] [data-asked] dd")).toBe("rails");
  expect(at("[data-fence-leg='fence'] [data-said]")).toBe("the chat road block draws the rails");
  expect(at("[data-fence-leg='fence'] [data-waits]")).toBe("⊘ waits on brief");
  expect(host.querySelector("[data-trunk]")).not.toBeNull();
  expect(host.textContent).not.toContain("├─");

  if (import.meta.env.VITE_SHOT) {
    const figure = host.querySelector("figure");
    if (figure) await page.screenshot({ path: "__shots__/road-fence-tree.png", element: figure });
  }
  await close();
});

// 12-25, the human: "looks like we optimized the report output (of mission) but the render for mission hasn't got
// updated to the latest". The forms the road has now; tests/report-drift.test.ts runs the printers themselves.
const long = [
  "acme/new-site (acme/site) · road · 12-25 05:00 UTC",
  "█░░  tx-root: 1 of 3 legs done · 0 proven by a run · now: tx-root · waits on you: ask-top-bar",
  "",
  "All accounts are out. Waiting until 2026-12-25 11:30 UTC.",
  "",
  "  ▶  tx-root              The second round · 1 of 3                 ◀ now",
  "                          blocks: crew (next), ship-round-two (next), docs-round-two",
  "                          (next), bench-round-two (next)",
  "  ├─╮",
  "  │ ✔☺ tx-root-read-all   The human, 12-24: read all first",
  "  │ ▶  tx-root-write-path One write path for the ledger            ◀ now",
  "  │                       · tx-root-write.1 the first test fails before      [behavior, not run]",
  "  │ ?  ask-top-bar        ◀ waits on you · asked 10h ago",
  "  │                       Where does the count go? Pick: beside the name.",
  "  │                       shapes: top-bar-count (next), top-bar-phone (next), crew",
  "  │                       (next)",
  "  ├─╯",
  "  ○  crew                 The crew page",
  "a line of a form that is not known yet",
  "  ◎  rounds               Long run: round after round, in docs/missions/site.md",
  "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word",
  "",
  "open, on no leg: stray",
].join("\n");

/** The long road, on a page this wide. */
const drawLong = async (width: number) => {
  await page.viewport(width, 900);
  const { host, close } = await draw(`${fence}\n${long}\n${fence}`);
  return {
    host,
    close,
    at: (selector: string) =>
      host.querySelector(`figure[data-road-fence] ${selector}`)?.textContent,
  };
};

test("a renamed mission's road draws too: its shown name, and its key", async () => {
  const { at, close } = await drawLong(1280);
  expect(at("figcaption")).toBe("acme/new-site (acme/site) road · 12-25 05:00 UTC");
  await close();
});

test("a long run counts the round it is on, and says what is now and what waits", async () => {
  const { host, at, close } = await drawLong(1280);

  const bar = host.querySelector("[role='progressbar']");
  expect(bar?.getAttribute("aria-valuenow")).toBe("1");
  expect(bar?.getAttribute("aria-valuemax")).toBe("3");
  expect(at("[data-round]")).toBe("tx-root");
  expect(at("[data-tally]")).toBe("0 proven by a run · now: tx-root · waits on you: ask-top-bar");
  await close();
});

test("what an ask shapes, and what a leg blocks over two lines, stand on their own, not in the question", async () => {
  const { host, at, close } = await drawLong(1280);

  expect(at("[data-fence-leg='ask-top-bar'] [data-asked] dd")).toBe("beside the name.");
  expect(at("[data-fence-leg='ask-top-bar'] [data-holds='shapes']")).toBe(
    "shapes: top-bar-count (next), top-bar-phone (next), crew (next)",
  );
  expect(at("[data-fence-leg='tx-root'] [data-holds='blocks']")).toBe(
    "blocks: crew (next), ship-round-two (next), docs-round-two (next), bench-round-two (next)",
  );
  expect(host.querySelector("[data-fence-leg='tx-root'] [data-asked]")).toBeNull();
  await close();
});

test("the lines around the legs show: accounts that are out, streams on no leg; a line of no known form too", async () => {
  const { at, close } = await drawLong(1280);
  expect(at("[data-note]")).toBe("All accounts are out. Waiting until 2026-12-25 11:30 UTC.");
  expect(at("[data-foot]")).toBe("open, on no leg: stray");
  expect(at("[data-fence-leg='crew']")).toContain("a line of a form that is not known yet");
  await close();
});

test.each([390, 1280])(
  "a long name shows whole, and the texts stand in one column: %i",
  async (width) => {
    const { host, close } = await drawLong(width);
    const names = [...host.querySelectorAll<HTMLElement>("[data-fence-leg] [title]")].filter(
      (one) => one.classList.contains("font-mono"),
    );
    expect(names.map((one) => one.textContent)).toContain("tx-root-write-path");
    expect(names.filter((one) => one.scrollWidth > one.clientWidth)).toEqual([]);

    const lefts = (selector: string) => [
      ...new Set(
        [...host.querySelectorAll(selector + " > div [data-said]")].map((one) =>
          Math.round(one.getBoundingClientRect().left),
        ),
      ),
    ];
    // on a phone a name has its own line, so a branch's texts stand 20px in, as its names do
    const [text = 0] = lefts("[role='list'] > [data-fence-leg]");
    expect(lefts("[role='list'] > [data-fence-leg]")).toEqual([text]);
    expect(lefts("[data-branch] > [data-fence-leg]")).toEqual([width < 640 ? text + 20 : text]);
    await close();
  },
);

// 12-25, the human: "make it short". A leg shows its 3 newest streams and counts the others, after what it blocks.
test.each([390, 1280])(
  "a short road: what a leg blocks, its newest streams, then how many more, as quiet as they are: %i",
  async (width) => {
    await page.viewport(width, 844);
    const { host, close } = await draw(`${fence}\n${shortRoads[0]}\n${fence}`);
    const at = (selector: string) =>
      host.querySelector<HTMLElement>(`[data-fence-leg='build'] ${selector}`) ??
      expect.fail(selector);
    const [holds, more] = [at("[data-holds='blocks']"), at("[data-more]")];
    const steps = [...host.querySelectorAll("[data-fence-leg='build'] [data-step]")];

    expect(host.querySelector("[data-loose]")).toBeNull();
    expect(holds.textContent).toBe("blocks: ship (next)");
    expect(steps).toHaveLength(3);
    expect(more.textContent).toBe("2 more open streams");

    // one under the other, and the count looks as a stream does
    const tops = [holds, ...steps, more].map((one) => one.getBoundingClientRect().top);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    const look = (one: Element = more) => {
      const { color, fontSize, fontFamily, paddingLeft } = getComputedStyle(one);
      return { color, fontSize, fontFamily, paddingLeft };
    };
    expect(look()).toEqual(look(steps[0]));

    const folds = [...host.querySelectorAll<HTMLElement>("[data-fence-leg='…']")];
    expect(folds.map((one) => one.textContent)).toEqual([
      "3 more done legs, 1 open stream on them",
      "1 more next leg",
    ]);
    expect(folds.filter((one) => one.scrollWidth > one.clientWidth)).toEqual([]);

    if (import.meta.env.VITE_SHOT) {
      const figure = host.querySelector("figure");
      const path = `__shots__/short-road-${width}.png`;
      if (figure) await page.screenshot({ path, element: figure });
    }
    await close();
  },
);

test("any other fence stays code: a plain one, one with a language, one that only looks like a road", async () => {
  const { host, close } = await draw(
    [
      `${fence}`,
      "ls -la",
      fence,
      "",
      `${fence}text`,
      road,
      fence,
      "",
      fence,
      "not a road · road · now",
      fence,
    ].join("\n"),
  );
  expect(host.querySelector("figure[data-road-fence]")).toBeNull();
  expect(host.querySelectorAll("pre").length).toBe(3);

  await close();
});
