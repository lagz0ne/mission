import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { routeTree } from "@/routes";

test("queue and Asks bookmarks, and an old notification's link, open the missions in place of the old entry", async () => {
  const scope = createScope({ capsules: [exits({ store: localStorage })] });
  for (const link of ["/queue", "/queue?request=old", "/queue#hq-old", "/asks", "/asks?from=push"]) {
    const history = createMemoryHistory({ initialEntries: ["/settings", link] });
    const router = createRouter({ routeTree, history, context: { scope } });
    await router.load();
    await expect.poll(() => history.location.href).toBe("/#missions");

    history.back();
    expect(history.location.href).toBe("/settings");
  }
  await scope.close();
});
