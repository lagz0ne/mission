import { Outlet } from "@tanstack/react-router";
import { expect, test, vi } from "vite-plus/test";

import "@/style.css";

// Hold the code, not a synthetic route loader. The real routes must tell the router to wait for it.
const file = vi.hoisted(() => ({ gate: Promise.withResolvers<void>(), requests: 0 }));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  lazyRouteComponent: () =>
    Object.assign(() => null, {
      preload: () => {
        file.requests++;
        return file.gate.promise;
      },
    }),
}));

test("every lazy page holds the frame and one status while its module comes", async () => {
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");
  const { openMission } = await import("./mission-screen");

  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <main className="flex h-dvh flex-col">
        <Outlet />
      </main>
    ),
  });

  const one = await openMission("/tinker", { appRoutes: true, missions: [] });
  const { router, element } = one;

  // Only redirects and the one eager page have no module to wait for.
  const skip = new Set(["/queue", "/asks", "/engines", "/tinker"]);
  try {
    const paths = Object.values(router.routesById)
      .filter((route) => "path" in route.options && !skip.has(route.fullPath))
      .map((route) => route.fullPath);
    expect(paths).toContain("/terminals/$terminal");
    expect(paths).toContain("/harnesses");

    for (const path of paths) {
      const href = path.replace(/\$\w+/g, "sample");
      file.gate = Promise.withResolvers<void>();
      file.requests = 0;
      const opening = router.navigate({ href });

      const shown = () => element.querySelectorAll("main [role=status]");
      await expect.poll(() => shown().length, { message: path }).toBe(1);
      expect(file.requests, path).toBeGreaterThan(0);
      expect(shown()[0]?.textContent, path).toMatch(/^Loading .+…$/);
      const shape = element.querySelector("main [data-loading] [aria-hidden=true]");
      expect(shape?.checkVisibility({ visibilityProperty: true }), path).toBe(true);

      file.gate.resolve();
      await opening;
      await router.navigate({ href: "/tinker" });
      router.clearCache();
    }
  } finally {
    file.gate.resolve();
    await one.close();
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
}, 30000);
