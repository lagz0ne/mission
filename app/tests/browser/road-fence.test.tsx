import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Markdown } from "@/components/markdown";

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
  expect(at("[data-fence-leg='brief'] [data-blocks]")).toBe("blocks: fence (next)");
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
    const { page } = await import("vite-plus/test/browser/context");
    const figure = host.querySelector("figure");
    if (figure) await page.screenshot({ path: "__shots__/road-fence-tree.png", element: figure });
  }
  await close();
});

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
