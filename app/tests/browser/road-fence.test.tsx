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

const draw = async (text: string) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Markdown>{text}</Markdown>));
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
};

test("a mission road fence draws as Mission's road: the key and when, the bar, a line a leg with its state; no legend", async () => {
  const { host, close } = await draw(`The report.\n\n${fence}\n${road}\n${fence}\n\nWAITING: human - logo`);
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
  expect(at("[data-tally]")).toBe("6 proven by a run · 1 your word · now: build · waits on you: logo");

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
  expect(at("[data-fence-leg='build'] [data-step]")).toBe("build.1the list page rendersbehavior, not run");
  expect(at("[data-fence-leg='copy']", "title")).toBe("the human's word");
  expect(at("[data-fence-leg='ship']", "title")).toBe("done, no run proves it");
  expect(at("[data-fence-leg='logo'] [data-said]")).toBe("waits on you · asked 2h ago");
  expect(at("[data-fence-leg='logo'] [data-asked]")).toBe("Which logo? I pick the round one: it reads at 16 px.");
  expect(at("")).not.toContain("✔ = a run passed");
  expect(host.textContent).toContain("WAITING: human - logo");

  await close();
});

test("any other fence stays code: a plain one, one with a language, one that only looks like a road", async () => {
  const { host, close } = await draw(
    [`${fence}`, "ls -la", fence, "", `${fence}text`, road, fence, "", fence, "not a road · road · now", fence].join("\n"),
  );
  expect(host.querySelector("figure[data-road-fence]")).toBeNull();
  expect(host.querySelectorAll("pre").length).toBe(3);

  await close();
});
