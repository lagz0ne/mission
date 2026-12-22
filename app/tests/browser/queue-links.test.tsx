import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { routeTree } from "@/routes";

for (const path of ["/queue?id=hq-one", "/queue#hq-one", "/queue?request=hq-one#hq-two"]) {
  test("Queue link opened directly resolves the request in " + path, async () => {
    const scope = createScope({ capsules: [exits({ store: localStorage })] });
    const tab = await scope.ready;
    const history = createMemoryHistory({ initialEntries: [path] });
    const router = createRouter({ routeTree, history, context: { scope } });

    try {
      await router.load();
      await expect
        .poll(() => router.state.matches.at(-1)?.search)
        .toMatchObject({ request: "hq-one" });
    } finally {
      await tab.close();
    }
  });
}

test("the old /engines address opens Accounts", async () => {
  const scope = createScope({ capsules: [exits({ store: localStorage })] });
  const tab = await scope.ready;
  const history = createMemoryHistory({ initialEntries: ["/engines"] });
  const router = createRouter({ routeTree, history, context: { scope } });

  try {
    await router.load();
    await expect.poll(() => router.state.location.pathname).toBe("/accounts");
  } finally {
    await tab.close();
  }
});
