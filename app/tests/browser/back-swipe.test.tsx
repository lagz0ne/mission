import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { BackSwipe } from "@/shell/back-swipe";

import "@/style.css";

// Settings on a phone: a swipe from the left goes back to the screen before it, the screen following the finger; a
// short one comes back; opened on it, back is the missions (the human, 12-13: "The setting page should also be able to
// swipe to go back to previous").

const finger = (target: Element, x: number, y: number) =>
  new Touch({ identifier: 1, target, clientX: x, clientY: y });

/** A finger from x0 to x1 at one height in four steps 40 ms apart, then up. */
const drag = async (target: Element, x0: number, x1: number) => {
  target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [finger(target, x0, 300)] }));

  for (const step of [0.25, 0.5, 0.75, 1]) {
    await new Promise((done) => setTimeout(done, 40));
    target.dispatchEvent(
      new TouchEvent("touchmove", { bubbles: true, touches: [finger(target, x0 + (x1 - x0) * step, 302)] }),
    );
  }

  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
};

const open = async (entries: string[]) => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const root = createRootRoute();
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => (
        <BackSwipe>
          <p data-page={path}>{path}</p>
        </BackSwipe>
      ),
    });
  const router = createRouter({
    routeTree: root.addChildren([page("/"), page("/agents"), page("/settings")]),
    history: createMemoryHistory({ initialEntries: entries, initialIndex: entries.length - 1 }),
  });
  const host = document.createElement("div");
  host.style.width = "390px";
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={scope}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.querySelector("[data-page='/settings']")).not.toBeNull();

  return {
    router,
    text: () => {
      const found = host.querySelector("[data-page='/settings']");
      if (!found) throw new Error("no settings");
      return found;
    },
    screen: () => host.querySelector<HTMLElement>("[data-back-swipe]"),
    close: async () => {
      await act(async () => view.unmount());
      host.remove();
      await scope.close();
    },
  };
};

test("a swipe from the left on Settings goes back to the screen before it; a short one or one to the left stays", async () => {
  const { router, text, screen, close } = await open(["/", "/agents", "/settings"]);

  // short: it follows the finger, then comes back
  await drag(text(), 20, 60);
  expect(router.state.location.pathname).toBe("/settings");
  expect(screen()?.style.transform).toBe("");

  // to the left: nothing is there, it gives a little and comes back
  await drag(text(), 300, 100);
  expect(router.state.location.pathname).toBe("/settings");
  expect(screen()?.style.transform).toBe("");

  // from the left past the line: off to the right, and the screen before it
  await drag(text(), 10, 250);
  expect(screen()?.style.transform).toBe("translate3d(390px, 0px, 0px)");
  await expect.poll(() => router.state.location.pathname).toBe("/agents");

  await close();
});

test("opened on Settings, with no screen before it, a swipe back goes to the missions", async () => {
  const { router, text, close } = await open(["/settings"]);

  await drag(text(), 10, 250);
  await expect.poll(() => router.state.location.pathname).toBe("/");

  await close();
});
