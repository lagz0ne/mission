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
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { BackSwipe } from "@/shell/back-swipe";
import { TopBar } from "@/shell/top-bar";

import "@/style.css";

const open = async (entries: string[]) => {
  await page.viewport(390, 844);
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;

  const root = createRootRoute({
    component: () => (
      <BackSwipe>
        <Outlet />
      </BackSwipe>
    ),
  });

  const child = (path: string) =>
    createRoute({
      path,
      getParentRoute: () => root,
      component: () => (
        <>
          <TopBar home={path.startsWith("/chats/") ? "chats" : "missions"}>{path}</TopBar>
          <article data-page={path}>
            <textarea />
            <pre>Code</pre>
            <div role="dialog">Dialog</div>
            <div data-carousel className="w-24 overflow-x-auto">
              <div className="w-96">Slide</div>
            </div>
          </article>
        </>
      ),
    });

  const paths = [
    "/",
    "/queue",
    "/terminals",
    "/terminals/example",
    "/settings",
    "/settings/plugins/a/b",
    "/chats",
    "/chats/one",
    "/m/project/name",
  ];
  const router = createRouter({
    routeTree: root.addChildren(paths.map(child)),
    history: createMemoryHistory({ initialEntries: entries, initialIndex: entries.length - 1 }),
  });

  const host = document.createElement("main");
  document.body.append(host);
  const view = createRoot(host);

  await act(async () =>
    view.render(
      <ScopeProvider scope={scope}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await expect
    .poll(() => host.querySelector("[data-page]")?.getAttribute("data-page"))
    .toBe(entries.at(-1));

  return {
    router,
    host,
    close: async () => {
      await act(async () => view.unmount());
      host.remove();
      await scope.close();
    },
  };
};

const swipe = (host: HTMLElement, selector: string, end = "touchend") => {
  const target = host.querySelector(selector);
  if (!target) throw new Error("No " + selector);

  const touch = (type: string, x: number) =>
    target.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        touches: x ? [new Touch({ identifier: 1, target, clientX: x, clientY: 45 })] : [],
      }),
    );

  touch("touchstart", 20);
  touch("touchmove", 210);
  touch(end, 0);
};

test("back by touch and back by tap unwind the same stack without looping between tabs", async () => {
  const { host, router, close } = await open(["/chats", "/terminals", "/queue"]);
  try {
    host.querySelector<HTMLAnchorElement>("header a")?.click();
    await expect.poll(() => router.state.location.pathname).toBe("/terminals");

    swipe(host, "article");
    await expect.poll(() => router.state.location.pathname).toBe("/chats");
    expect(host.querySelector<HTMLElement>("[data-back-swipe]")?.style.transform).toBe("");

    swipe(host, "article");
    await expect.poll(() => router.state.location.pathname).toBe("/");
    expect(router.history.canGoBack()).toBe(false);
  } finally {
    await close();
  }
});

test("a terminal or a plugin opened from a direct URL falls back one level", async () => {
  for (const [path, fallback] of [
    ["/terminals/example", "/terminals"],
    ["/settings/plugins/a/b", "/settings"],
  ] as const) {
    const { host, router, close } = await open([path]);
    try {
      expect(host.querySelector("header a")?.getAttribute("href")).toBe(fallback);

      swipe(host, "article");
      await expect.poll(() => router.state.location.pathname).toBe(fallback);
      expect(router.history.canGoBack()).toBe(false);
    } finally {
      await close();
    }
  }
});

test("cancelled gestures restore the page, and controls, dialogs and scrollable children keep their touches", async () => {
  const { host, router, close } = await open(["/queue"]);
  try {
    swipe(host, "article", "touchcancel");
    const surface = host.querySelector<HTMLElement>("[data-back-swipe]");
    expect(surface?.style.transform).toBe("");
    expect(surface?.hasAttribute("data-moved")).toBe(false);

    for (const selector of ["textarea", "pre", "[role=dialog]", "[data-carousel] > div"]) {
      swipe(host, selector);
      expect(surface?.style.transform).toBe("");
    }
    expect(router.state.location.pathname).toBe("/queue");
  } finally {
    await close();
  }
});

test("mission and conversation strips keep their own menu gestures, with no outer swipe competing", async () => {
  for (const path of ["/m/project/name", "/chats/one"]) {
    const { host, close } = await open([path]);
    try {
      expect(host.querySelector("[data-back-swipe]")).toBeNull();
    } finally {
      await close();
    }
  }
});
