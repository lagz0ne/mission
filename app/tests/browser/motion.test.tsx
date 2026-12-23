import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { WorkingDots } from "@/components/working-dots";
import { shell } from "@/shell";
import { switchType } from "@/shell/state";

import "@/style.css";

// Motion, as the browser runs it: a sheet slides in on the drawer curve, a button gives under a press. Only transform
// properties move, so the compositor does the work.

/** Every style rule of the page's sheets, inside layers and media too. */
const rules = (list: CSSRuleList): CSSStyleRule[] =>
  [...list].flatMap((rule) =>
    rule instanceof CSSStyleRule
      ? [rule]
      : rule instanceof CSSGroupingRule || rule instanceof CSSLayerBlockRule
        ? rules(rule.cssRules)
        : [],
  );

test("a sheet slides in from its side on the drawer curve: a transition of translate, 300 ms", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  // closed, then opened: as a sheet opens from a tap
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <Sheet open={open}>
          <SheetContent side="right" data-sheet>
            <SheetTitle>Progress</SheetTitle>
          </SheetContent>
        </Sheet>,
      ),
    );
  await draw(false);
  await draw(true);

  const sheet = () => document.querySelector<HTMLElement>("[data-sheet]");
  await expect
    .poll(() =>
      (sheet()?.getAnimations() ?? []).some(
        (one) => one instanceof CSSTransition && one.transitionProperty === "translate",
      ),
    )
    .toBe(true);
  const style = getComputedStyle(sheet() ?? document.body);
  expect(style.transitionDuration).toContain("0.3s");
  expect(style.transitionTimingFunction).toContain("cubic-bezier(0.32, 0.72, 0, 1)");

  await act(async () => root.unmount());
  host.remove();
});

test("a button gives under a press: scale 0.97, and its scale is part of its transition", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Button>Send</Button>));

  const press = [...document.styleSheets]
    .flatMap((sheet) => rules(sheet.cssRules))
    .find((rule) => rule.selectorText.includes("button:not(:disabled):active"));
  expect(press?.style.scale).toBe("0.97");
  const button = host.querySelector("button");
  if (!button) throw new Error("no button");
  expect(getComputedStyle(button).transitionProperty).toContain("scale");

  await act(async () => root.unmount());
  host.remove();
});

/** The style rules under the page's reduce-motion media rules. */
const reduced = () =>
  [...document.styleSheets].flatMap((sheet) =>
    [...sheet.cssRules].flatMap((rule) =>
      rule instanceof CSSMediaRule && rule.conditionText.includes("prefers-reduced-motion: reduce")
        ? rules(rule.cssRules)
        : [],
    ),
  );

/** The properties a keyframe effect moves, by name, sorted. */
const movesOf = (frames: ComputedKeyframe[]) => {
  const skip = new Set(["offset", "computedOffset", "easing", "composite"]);
  const moved = new Set(
    frames.flatMap((frame) => Object.keys(frame).filter((key) => !skip.has(key))),
  );
  return [...moved].toSorted((a, b) => a.localeCompare(b));
};

/** What a view transition's animation does: its picture, its time, its curve and the properties it moves. */
const look = (effect: KeyframeEffect) => {
  // a CSS animation's curve sits on its keyframes
  const frames = effect.getKeyframes();

  return {
    picture: effect.pseudoElement ?? "",
    time: Number(effect.getComputedTiming().duration),
    curve: frames[0]?.easing ?? "",
    moves: movesOf(frames),
  };
};

/** A tab's router on a mission, a menu beside it, with the app's view transitions; each one started is kept. */
const missions = async () => {
  const frame = shell();
  const tab = await createScope({ capsules: [exits({ store: localStorage }), frame] }).ready;
  const started: { types: string[]; ready: Promise<void> }[] = [];
  const own = document.startViewTransition.bind(document);
  document.startViewTransition = (update) => {
    const transition = own(update);
    started.push({
      types: typeof update === "object" ? [...(update.types ?? [])] : [],
      ready: transition.ready,
    });
    return transition;
  };

  const root = createRootRoute({
    component: () => (
      <>
        <div data-panes className="flex h-40">
          <nav aria-label="Missions menu" className="w-20" />
          <Outlet />
        </div>
        {/* another strip that swipes (a sheet's): not the mission pane */}
        <div data-swipe className="h-10" />
      </>
    ),
  });
  const mission = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    component: () => (
      <div data-swipe className="flex-1 bg-background">
        {mission.useParams().slug}
      </div>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      mission,
      createRoute({ getParentRoute: () => root, path: "/settings", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/m/demo/a"] }),
    // as cmds/browser.tsx gives it: the move asks shell.switchTypes
    defaultViewTransition: {
      types: ({ fromLocation, toLocation }) =>
        tab.run(frame.switchTypes, {
          input: { from: fromLocation?.pathname ?? "", to: toLocation.pathname },
        }),
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () => page.render(<RouterProvider router={router} />));

  return {
    tab,
    frame,
    host,
    router,
    started,
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      document.startViewTransition = own;
      await tab.close();
    },
  };
};

test("switching missions crossfades the mission pane, 200 ms on ease-out by opacity and transform; the rest stays; nothing else does", async () => {
  const { host, router, started, close } = await missions();
  await expect.poll(() => host.querySelector("[data-panes]")?.textContent).toBe("a");

  // one mission to another: the pane alone, by its name, fades and slides a few px
  await act(async () =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "demo", slug: "b" } }),
  );
  expect(started.map((one) => one.types)).toEqual([[switchType]]);
  await started[0]?.ready;
  const moving = document
    .getAnimations()
    .flatMap((one) => (one.effect instanceof KeyframeEffect ? [look(one.effect)] : []))
    .filter((one) => one.picture.startsWith("::view-transition"));
  expect(moving.map((one) => one.picture).toSorted((a, b) => a.localeCompare(b))).toEqual([
    "::view-transition-new(mission-pane)",
    "::view-transition-old(mission-pane)",
  ]);
  for (const one of moving) {
    expect(one.time).toBeLessThanOrEqual(300);
    expect(one.curve).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(one.moves).toEqual(["opacity", "transform"]);
  }
  await expect.poll(() => host.querySelector("[data-panes]")?.textContent).toBe("b");

  // to another place, or the same mission again: no transition
  await act(async () => router.navigate({ to: "/settings" }));
  await act(async () =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "demo", slug: "b" } }),
  );
  expect(started).toHaveLength(1);

  // a phone set to reduce motion swaps the pane in place
  const still = reduced().filter((rule) => rule.selectorText.includes("(mission-pane)"));
  expect(still.map((rule) => rule.style.animationName)).toEqual(["none"]);
  expect(still[0]?.selectorText).toContain("::view-transition-old(mission-pane)");
  expect(still[0]?.selectorText).toContain("::view-transition-new(mission-pane)");

  await close();
});

test("a view transition only from one mission to another", async () => {
  const { tab, frame, close } = await missions();
  const types = (from: string, to: string) => tab.run(frame.switchTypes, { input: { from, to } });

  expect(types("/m/demo/a", "/m/demo/b")).toEqual([switchType]);
  expect(types("/m/demo/a", "/m/other/a")).toEqual([switchType]);
  expect(types("/m/demo/a", "/m/demo/a")).toBe(false);
  expect(types("/m/demo/a", "/settings")).toBe(false);
  expect(types("/agents/a1", "/m/demo/a")).toBe(false);
  expect(types("", "/m/demo/a")).toBe(false);

  await close();
});

test("the yellow work dots turn together without moving the timer and stay still with reduced motion", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const motion = (value: string) =>
    cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });

  try {
    await motion("no-preference");
    await act(async () =>
      root.render(
        <div className="flex">
          <WorkingDots />
          <span>1m 15s</span>
        </div>,
      ),
    );
    const dots = host.querySelector("svg");
    const timer = host.querySelector("span");
    if (!dots || !timer) throw new Error("missing work indicator");
    const left = timer.getBoundingClientRect().left;
    const animations = () => dots.getAnimations({ subtree: true });
    expect(animations()).toHaveLength(1);
    const turn = animations()[0];
    if (!(turn?.effect instanceof KeyframeEffect)) throw new Error("missing turn");
    expect(turn.effect.target).toBe(dots);
    expect(movesOf(turn.effect.getKeyframes())).toEqual(["transform"]);
    expect(turn.effect.getTiming().iterations).toBe(Infinity);
    turn.pause();
    turn.currentTime = 350;
    expect(timer.getBoundingClientRect().left).toBe(left);
    expect(getComputedStyle(dots).color).toBe("rgb(177, 124, 0)");
    host.classList.add("dark");
    expect(getComputedStyle(dots).color).toBe("rgb(255, 226, 40)");

    await motion("reduce");
    await expect.poll(() => animations().length).toBe(0);
    expect(dots.checkVisibility()).toBe(true);
    expect(timer.getBoundingClientRect().left).toBe(left);
  } finally {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    await act(async () => root.unmount());
    host.remove();
  }
});
