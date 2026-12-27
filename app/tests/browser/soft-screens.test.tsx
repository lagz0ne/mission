import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";

import "@/style.css";
import { fakeBook } from "./accounts-place";

// Keep the actual routes, dock, swipe and view transitions, with the tab's services faked.
async function open() {
  await page.viewport(390, 844);
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");

  const { PagePane } = await import("@/shell/frame");
  const { PhonePlaces } = await import("@/shell/rail");
  const { BackSwipe } = await import("@/shell/back-swipe");
  const { openMission, memoryStore } = await import("./mission-screen");
  const { loginsNow } = await import("./paseo-side");

  loginsNow.managed = loginsNow.book = fakeBook();
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <div data-frame className="flex h-dvh flex-col">
        <PagePane>
          <BackSwipe>
            <Outlet />
          </BackSwipe>
        </PagePane>
        <PhonePlaces />
      </div>
    ),
  });

  const one = await openMission("/accounts", {
    store: memoryStore(),
    intent: true,
    switchFade: true,
    fill: true,
    missions: [],
    calls: {
      listHosts: () => ({
        self: { label: "Loft" },
        hosts: [
          {
            serverId: "studio",
            registrationId: "link",
            label: "Studio",
            status: "offline",
            enabled: true,
          },
        ],
      }),
    },
  });

  const get = (q: string) => one.element.querySelector<HTMLElement>(q)!;
  await expect.poll(() => get('a[href^="/accounts/claude"]')).toBeTruthy();

  const moves: string[][] = [];
  const pictures: Promise<{
    duration: number;
    leave: number;
    transform: string;
    targets: string[];
  } | null>[] = [];
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = (update) => {
    moves.push(typeof update === "object" ? [...(update.types ?? [])] : []);
    const transition = start(update);
    pictures.push(
      transition.ready.then(
        () => {
          const animations = document
            .getAnimations()
            .flatMap(({ effect }) =>
              effect instanceof KeyframeEffect &&
              effect.pseudoElement?.startsWith("::view-transition")
                ? [effect]
                : [],
            );
          const enter = get("main")
            .getAnimations()
            .find((a) => a instanceof CSSAnimation && a.animationName === "pane-enter")?.effect;
          const old = animations[0];
          if (!(enter instanceof KeyframeEffect) || !old) return null;

          // A shorter snapshot animation would cut off the incoming page as well.
          const duration = Number(enter.getTiming().duration);
          const gone = old.getKeyframes().find((frame) => frame.opacity === "0");
          if (old.getTiming().duration !== duration || !gone) return null;
          return {
            targets: animations.map((effect) => effect.pseudoElement ?? "").sort(),
            duration,
            leave: Math.round(gone.computedOffset * duration),
            transform: String(enter.getKeyframes()[0]?.transform),
          };
        },
        () => null,
      ),
    );
    return transition;
  };

  return {
    get,
    moves,
    pictures,
    close: async () => {
      document.startViewTransition = start;
      await one.close();
      routeTree.update({ component: frame });
      delete document.documentElement.dataset.onePlace;
    },
  };
}

const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

test("Accounts to a login and back keeps the heading, focus and first painted list position", async () => {
  const { get, moves, pictures, close } = await open();
  try {
    const title = () => get("main h1");
    const box = () => title().closest(".overflow-y-auto")!;
    const top = title().getBoundingClientRect().top;
    box().scrollTop = 48;
    await paint();

    get('a[href^="/accounts/claude"]').click();
    await expect.poll(() => title()?.textContent).toContain("@");
    expect(moves).toEqual([["page-forward"]]);
    expect(await pictures[0]).toEqual({
      targets: ["::view-transition-old(page-pane)"],
      duration: 200,
      leave: 80,
      transform: "translateX(12px)",
    });
    expect(title().getBoundingClientRect().top).toBe(top);
    expect(document.activeElement).toBe(title());
    get('main a[href="/accounts"]').click();

    for (let i = 0; i < 60 && title()?.textContent !== "Accounts"; i++) await paint();
    expect(title()?.textContent).toBe("Accounts");
    expect(box().scrollTop).toBe(48);

    expect(moves.at(-1)).toEqual(["page-back"]);
    expect(await pictures[1]).toMatchObject({
      duration: 200,
      leave: 80,
      transform: "translateX(-12px)",
    });
    expect(document.activeElement).toBe(title());
  } finally {
    await close();
  }
});

test("Settings keeps content on every paint, a second tap wins, and a swipe back has no second slide", async () => {
  const { get, moves, pictures, close } = await open();
  const height = () => get("main h1")?.getBoundingClientRect().top;
  const top = height();
  try {
    get('[aria-label="Settings"]').click();
    for (let i = 0; i < 90 && !get("[data-host=link] a"); i++) {
      await paint();
      expect(height()).toBe(top);
    }

    expect(moves).toEqual([["place-switch"]]);
    expect(await pictures[0]).toMatchObject({ duration: 140, leave: 60, transform: "none" });

    const link = get("[data-host=link] a");
    const { left, top: y } = link.getBoundingClientRect();
    const hit = document.elementFromPoint(left + 10, y + 10);
    expect(hit?.closest("a")).toBe(link);
    link.click();

    await expect.poll(() => get("main h1")?.textContent).toBe("Studio");
    expect(height()).toBe(top);
    expect(moves.at(-1)).toEqual(["page-forward"]);

    const target = get("[data-back-swipe]");
    const move = (type: string, clientX: number) =>
      target.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          touches: [new Touch({ target, identifier: 1, clientX, clientY: 180 })],
        }),
      );

    move("touchstart", 2);
    move("touchmove", 260);
    move("touchend", 260);

    await expect.poll(() => get("main h1")?.textContent).toBe("Settings");
    expect(moves).toEqual([["place-switch"], ["page-forward"]]);
  } finally {
    await close();
  }
});

test("The strategy grows below the tap, and reduced motion swaps pages in place", async () => {
  const { get, moves, close } = await open();
  const reduce = (value: string) =>
    cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
  try {
    const row = get("[data-strategy] summary");
    row.scrollIntoView({ block: "center" });
    const y = () => row.getBoundingClientRect().top;
    const start = y();
    row.click();

    await paint();
    await paint();
    expect(y()).toBe(start);
    await reduce("reduce");

    get('[aria-label="Settings"]').click();
    await expect.poll(() => get("main h1")?.textContent).toBe("Settings");
    expect(moves).toEqual([]);
  } finally {
    await reduce("no-preference");
    await close();
  }
});
