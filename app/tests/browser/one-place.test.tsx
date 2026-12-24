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
    expect(host.querySelectorAll("button[aria-expanded=false]")).toHaveLength(6);
    expect(host.textContent).toContain("Sample. Nothing changes.");
    expect(host.textContent).not.toMatch(/Search|Website|Who uses what|Machines|Rehearsal/);
    expect(host.querySelector("select")).toBeNull();

    const rows = host.querySelectorAll("button[aria-expanded]");
    expect(rows[0]?.textContent).toContain("work@example.com");
    expect(rows[1]?.textContent).toContain("ann@example.com");
    expect(rows[2]?.textContent).toContain("Codex");
    expect(rows[3]?.textContent).toContain("GitHub");
  } finally {
    await close();
  }
});

test("one question at a time, with named buttons, cancel and undo", async () => {
  const { host, close } = await open("low");
  try {
    const row = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Claude, ann@example.com, 12% left"]',
    );
    if (!row) throw Error("missing account");
    await act(async () => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("true");

    const panel = document.getElementById(row.getAttribute("aria-controls") ?? "");
    if (!panel) throw Error("missing controls");
    const tap = async (label: string) => {
      const button = panel.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]');
      if (!button) throw Error("missing " + label);
      await act(async () => button.click());
    };
    expect(panel.querySelectorAll("button")).toHaveLength(3);
    expect(panel.querySelector("h3")?.textContent).toContain("Move 2 missions to");
    expect(panel.textContent).not.toContain("Remove");

    await tap("Cancel for Claude, ann@example.com");

    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });

    const menu = document.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain("Check now");
    await act(async () => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("false");

    const remove = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (node) => node.textContent === "Remove",
    );
    if (!remove) throw Error("missing Remove");
    await act(async () => remove.click());
    expect(panel.querySelector("h3")?.textContent).toContain("Move 2 missions and remove");

    await tap(
      "Move 2 missions from Claude, ann@example.com to Claude, work@example.com, 81% left, then remove the source account",
    );
    expect(panel.textContent).toContain("Moving 2 missions");

    await tap("Undo removal of Claude, ann@example.com");
    expect(panel.querySelectorAll("button")).toHaveLength(0);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await close();
  }
});
