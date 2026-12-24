import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { examples } from "@/paseo/one-fixtures";
import { OnePlace } from "@/paseo/one-place";
import { Rail } from "@/shell/rail";

async function open(state: string) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  function Screen() {
    const snapshot = examples[state];
    if (!snapshot) throw Error("missing example");

    return (
      <>
        <Rail />
        <OnePlace snapshot={snapshot} />
      </>
    );
  }
  const tree = createRootRoute({ component: Screen });
  const router = createRouter({
    routeTree: tree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    await router.load();
    root.render(
      <ScopeProvider scope={scope}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    );
  });
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await scope.close();
    },
  };
}

test("the default rail keeps both destinations, the sample is a single list", async () => {
  const { host, close } = await open("good");
  try {
    expect(host.querySelector("a[href='/harnesses']")).not.toBeNull();
    expect(host.querySelector("a[href='/accounts']")).not.toBeNull();
    expect(host.querySelectorAll("details[name=account]")).toHaveLength(6);
    expect(host.textContent).toContain("Sample. Nothing changes.");
    expect(host.textContent).not.toMatch(/Draft|All good|Who uses what|Machines|Rehearsal/);
    expect(host.querySelector("details[open]")).toBeNull();
    const summaries = host.querySelectorAll("details > summary");
    expect(summaries[0]?.textContent).toContain("work@example.com");
    expect(summaries[1]?.textContent).toContain("ann@example.com");
    expect(summaries[2]?.textContent).toContain("Codex");
    expect(summaries[3]?.textContent).toContain("GitHub");
  } finally {
    await close();
  }
});

test("a dead account opens in place and one choice covers both missions", async () => {
  const { host, close } = await open("dead");
  try {
    const row = host.querySelectorAll("details")[1];
    await act(async () => row?.querySelector("summary")?.click());
    expect(row?.textContent).toContain("Token expired");
    expect(row?.textContent).toContain("Sign in again");
    expect(row?.querySelectorAll("li")).toHaveLength(2);
    await act(async () => row?.querySelector("button")?.click());
    await expect.poll(() => row?.querySelectorAll("select").length).toBe(1);
    await act(async () => row?.querySelector("form")?.requestSubmit());
    await expect
      .poll(() => row?.textContent)
      .toContain("Would move 2 missions to Claude, work@example.com");
    expect(row?.textContent).toContain("after their turn");
    expect(host.querySelector("a[href^='/accounts/']")).toBeNull();
  } finally {
    await close();
  }
});
