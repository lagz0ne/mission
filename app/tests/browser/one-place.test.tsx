import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider, useResource } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { examples } from "@/paseo/one-fixtures";
import { OnePlace } from "@/paseo/one-place";
import { Rail } from "@/shell/rail";

async function open(state: string) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  function Screen() {
    const snapshot = useResource(examples)[state];
    if (!snapshot) throw Error("missing example");

    return (
      <>
        <Rail />
        <OnePlace snapshot={snapshot} demo />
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

test("the default rail keeps both destinations, and an installed tool alone never counts", async () => {
  const { host, close } = await open("empty");
  try {
    expect(host.querySelector("a[href='/harnesses']")).not.toBeNull();
    expect(host.querySelector("a[href='/accounts']")).not.toBeNull();
    expect(host.textContent).toContain("No accounts yet");
    expect(host.textContent).not.toMatch(/Empty tool|All good/);
  } finally {
    await close();
  }
});

test("a signed-in account without a number cannot produce All good", async () => {
  const { host, close } = await open("unknown");
  try {
    expect(host.textContent).toContain("Room not known");
    expect(host.textContent).not.toMatch(/All good|Not checked/);
  } finally {
    await close();
  }
});

test("a role edit rehearses without a save or a server", async () => {
  const { host, close } = await open("good");
  try {
    expect(host.textContent).toContain("All good. 3 AI accounts");
    expect(host.textContent).toContain("Draft");
    const edit = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Edit");
    await act(async () => edit?.click());

    const dialog = () => document.querySelector("[role=dialog]");
    await expect.poll(() => dialog()?.textContent).toContain("Rehearsal");
    await act(async () => dialog()?.querySelector("form")?.requestSubmit());
    await expect.poll(() => dialog()?.textContent).toContain("No settings saved");
    expect(dialog()?.textContent).not.toMatch(/Saved\.|successfully|applied/i);
  } finally {
    await close();
  }
});
