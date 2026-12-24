import { Outlet, type AnyRoute } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import "@/style.css";

// With APP_ONE_PLACE on, every Accounts place shows its title and "Loading" at once while its screen or first read is
// held, on a phone as on a desk: never an empty page.
test("with the one-place switch on, Accounts, Manage accounts and a mission page show a title and Loading at once", async () => {
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");
  const { openMission } = await import("./mission-screen");
  // the places only: the app's frame needs the whole shell
  const frame = routeTree.options.component;
  routeTree.update({ component: () => <Outlet /> });

  const all = (route: AnyRoute): AnyRoute[] => [
    route,
    ...((route.children as AnyRoute[] | undefined) ?? []).flatMap(all),
  ];
  // a child of /accounts by its own path (full paths are set only once a router is made)
  const routeAt = (path: string) => {
    const found = all(routeTree).find(
      (one) =>
        "path" in one.options &&
        one.options.path === path &&
        one.options.getParentRoute?.().options.path === "/accounts",
    );
    if (!found) throw Error("no route " + path);
    return found;
  };

  const places = [
    ["/accounts", "/"],
    ["/accounts/manage", "manage"],
    ["/accounts/Market/Orders", "$project/$slug"],
  ] as const;
  const seen: string[][] = [];
  try {
    for (const [width, height] of [
      [390, 844],
      [1280, 900],
    ] as const) {
      await page.viewport(width, height);
      for (const [path, own] of places) {
        // hold the place's own load, as a slow lazy screen or a slow first read would
        const route = routeAt(own);
        const loader = route.options.loader;
        const held = Promise.withResolvers<void>();
        Object.assign(route.options, { loader: () => held.promise });

        const { element, close } = await openMission(path, { missions: [] });
        const now = () => [
          path,
          [...element.querySelectorAll("h1")].map((one) => one.textContent ?? "").join(" | "),
          element.querySelector("[role=status]")?.textContent ?? "",
        ];

        try {
          await expect.poll(() => now()[1], { timeout: 1_000 }).toBeTruthy();
          seen.push(now());
        } finally {
          held.resolve();
          Object.assign(route.options, { loader });
          await close();
        }
      }
    }
    // a mission page is held inside the Accounts place: the place's own title and Loading cover it
    const once = places.map(([path]) => [path, "Accounts", "Loading accounts…"]);
    expect(seen).toEqual([...once, ...once]);
  } finally {
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});
