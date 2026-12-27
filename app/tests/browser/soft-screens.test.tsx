import { Outlet, type AnyRoute } from "@tanstack/react-router";
import { expect, test, vi } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";

import "@/style.css";
import { fakeBook } from "./accounts-place";

// Keep the actual routes, dock, swipe and view transitions, with the tab's services faked.
async function open(path = "/accounts", pair = false) {
  await page.viewport(390, 844);
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");

  const { PagePane } = await import("@/shell/frame");
  const { PhonePlaces } = await import("@/shell/rail");
  const { BackSwipe } = await import("@/shell/back-swipe");
  const { openMission, memoryStore, mission } = await import("./mission-screen");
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

  const one = await openMission(path, {
    appRoutes: true,
    store: memoryStore(),
    intent: true,
    switchFade: true,
    fill: true,
    missions: pair ? [mission("a", []), mission("b", [])] : [],
    leads: pair ? { a: "idle", b: "idle" } : {},
    timelines: { "lead-a": [], "lead-b": [] },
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
  if (path === "/accounts") {
    await expect.poll(() => get('a[href^="/accounts/claude"]')).toBeTruthy();
  }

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
    router: one.router,
    moves,
    pictures,
    close: async () => {
      document.startViewTransition = start;
      await Promise.all(pictures);
      await one.close();
      routeTree.update({ component: frame });
      delete document.documentElement.dataset.onePlace;
    },
  };
}

const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const start = vi.hoisted(() => ({
  requested: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
}));

vi.mock("@/chats/start", async (original) => {
  start.requested.resolve();
  await start.release.promise;
  return original();
});

test("a first visit without missions shows the dock while Start is still on the wire", async () => {
  const { get, close } = await open("/");
  try {
    await start.requested.promise;
    await expect.poll(() => get("main [role=status]")?.textContent).toBe("Loading missions…");
    expect(get('main [data-loading="chat"]')).toBeTruthy();
    expect(get("[data-phone-dock]").clientHeight).toBeGreaterThan(0);

    start.release.resolve();
    await expect.poll(() => get("main")?.textContent).toContain("No active missions.");
  } finally {
    start.release.resolve();
    await close();
  }
});

function delay(route: AnyRoute) {
  const loader = route.options.loader;
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  Object.assign(route.options, {
    loader: () => {
      requested.resolve();
      return release.promise;
    },
  });
  return {
    requested: requested.promise,
    finish() {
      Object.assign(route.options, { loader });
      release.resolve();
    },
  };
}

test("from Accounts a slow mission shows Missions loading beside the selected dock entry", async () => {
  const { get, close } = await open("/accounts", true);
  const { missionChat } = await import("@/routes");
  const slow = delay(missionChat);
  const link = '[data-phone-dock] [aria-label="Missions"]';
  try {
    get(link).click();
    await slow.requested;
    await expect.poll(() => get("main [role=status]")?.textContent).toBe("Loading missions…");
    expect(get('main [data-loading="chat"]')).toBeTruthy();
    expect(get(link).getAttribute("aria-current")).toBe("page");
    expect(get("main h1")?.textContent).not.toBe("Accounts");

    slow.finish();
    await expect.poll(() => get("[data-mission-name]")).toBeTruthy();
  } finally {
    slow.finish();
    await close();
  }
});

test("a slow mission switch keeps the chat and draft until the crossfade", async () => {
  const { get, router, moves, close } = await open("/m/mission/a", true);
  const { missionChat } = await import("@/routes");
  const box = () => get("[data-lead-chat] [data-composer] textarea");
  await expect.poll(box).toBeTruthy();
  const old = box();
  await page.elementLocator(old).fill("Keep this draft");

  const visit = (slug: string) =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug } });
  const slow = delay(missionChat);
  try {
    const switching = visit("b");
    await slow.requested;
    // Hold the new mission beyond the pending threshold, checking every paint.
    const until = performance.now() + 350;
    do {
      await paint();
      expect(get("main").textContent).not.toContain("Loading missions…");
      expect(box()).toBe(old);
      expect(old).toHaveValue("Keep this draft");
    } while (performance.now() < until);

    slow.finish();
    await switching;
    await expect.poll(() => get("[data-mission-name]")?.title).toBe("mission/b");
    expect(moves.at(-1)).toEqual(["mission-switch"]);
    await visit("a");
    await expect.poll(() => get("[data-mission-name]")?.title).toBe("mission/a");
    await expect.element(page.elementLocator(box())).toHaveValue("Keep this draft");
  } finally {
    slow.finish();
    await close();
  }
});

test.each([
  ["/settings", "/settings", "Settings"],
  ["/hosts/$server", "/hosts/studio", "Server"],
  ["/settings/plugins/$plugin/$screen", "/settings/plugins/demo/about", "Settings"],
])("a slow %s shows its frame while its module loads", async (pattern, to, title) => {
  const { get, router, close } = await open();
  const route = Object.values(router.routesById).find((item) => item.fullPath === pattern);
  if (!route) throw Error(pattern);
  const slow = delay(route);
  try {
    const visit = router.navigate({ to });
    await slow.requested;
    await expect.poll(() => get("main h1")?.textContent).toBe(title);
    expect(get("main [role=status]")?.textContent).toBe("Loading " + title.toLowerCase() + "…");

    slow.finish();
    await visit;
  } finally {
    slow.finish();
    await close();
  }
});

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

    for (let i = 0; i < 60 && title()?.textContent !== "Accounts"; i++) {
      await paint();
      expect(get("main [data-loading]")).toBeNull();
    }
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

test("a short read never paints an outline, and a longer one respects reduced motion", async () => {
  const { Loading } = await import("@/shell/loading");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  const reduce = (value: string) =>
    cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
  try {
    await reduce("reduce");
    const visible = () =>
      host.querySelector("[data-loading-row]")?.checkVisibility({ visibilityProperty: true });
    root.render(<Loading label="Loading accounts…" kind="accounts" />);
    await paint();
    expect(visible()).toBe(false);

    root.render(null);
    await paint();
    root.render(<Loading label="Loading accounts…" kind="accounts" />);
    await expect.poll(visible).toBe(true);
    expect(host.getAnimations({ subtree: true })).toHaveLength(0);
  } finally {
    root.unmount();
    host.remove();
    await reduce("no-preference");
  }
});
