import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { routeTree } from "@/routes";

test("queue bookmarks replace the old entry and drop request and HQ targets", async () => {
  const scope = createScope({ capsules: [exits({ store: localStorage })] });
  for (const link of ["/queue", "/queue?request=old", "/queue#hq-old"]) {
    const history = createMemoryHistory({ initialEntries: ["/settings", link] });
    const router = createRouter({ routeTree, history, context: { scope } });
    await router.load();
    await expect.poll(() => history.location.href).toBe("/asks");

    history.back();
    expect(history.location.href).toBe("/settings");
  }
  await scope.close();
});
