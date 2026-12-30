import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import type { Login } from "@/paseo/account-contract";
import { bridge } from "@/paseo/bridge";
import { githubNow } from "@/paseo/github";
import { examples, work } from "@/paseo/one-fixtures";
import { OnePlace } from "@/paseo/one-place";
import { ReadAccounts } from "@/paseo/one-read";
import { Rail } from "@/shell/rail";

async function open(state: string) {
  const scope = await createScope({
    capsules: [exits({ store: localStorage }), bridge.live({ serve: true })],
  }).ready;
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

function actions(host: HTMLElement) {
  const button = (label: string) => {
    const one = Array.from(host.querySelectorAll("button")).find(
      (node) =>
        node.getAttribute("aria-label") === label ||
        node.textContent === label ||
        node.textContent?.startsWith(label),
    );
    if (!one) throw Error("missing " + label);
    return one;
  };
  const tap = async (label: string) => act(async () => button(label).click());
  const menu = async (label: string, item: string) => {
    const row = button(label);
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });
    await act(async () => row.click());
    expect(host.querySelector("h1")?.textContent).toBe("Accounts");

    const choice = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (node) => node.textContent === item,
    );
    if (!choice) throw Error("missing " + item);
    await act(async () => choice.click());
  };
  return { button, tap, menu };
}

test("the low account moves two named missions through review, removal is explicit and undoable", async () => {
  const { host, close } = await open("low");
  const { tap, menu } = actions(host);
  const low = "Claude, ann@example.com, 12% left";
  try {
    await tap(low);
    expect(host.querySelector("h1")?.textContent).toBe("Move");
    expect(host.textContent).toContain("Market / Orders");
    expect(host.textContent).toContain("Market / Receipts");
    expect(host.textContent).not.toContain("Stock");

    await tap("Cancel");
    await menu(low, "Remove");
    await tap("Claudework@example.com");
    expect(host.querySelector("h1")?.textContent).toBe("Review");
    expect(host.textContent).toContain("After this turn");

    await tap("Move and remove");
    expect(host.textContent).toContain("Moving 2 missions");
    await tap("Undo removal of Claude, ann@example.com");
    expect(host.textContent).not.toContain("Moving");
  } finally {
    await close();
  }
});

test("the same screen lists project and mission dependencies and blocks a missing tool", async () => {
  const { host, close } = await open("good");
  const { button, tap, menu } = actions(host);
  try {
    await menu("Actions for Market", "Move");
    expect(host.textContent).toContain("3 missions");
    expect(host.textContent).toContain("Market / Stock");
    await tap("Cancel");

    await menu("Actions for Orders", "Move");
    expect(host.textContent).toContain("Doer · Codex");
    expect(host.textContent).toContain("only here");
    expect(host.textContent).toContain("Holds data");
    await tap("Machine");

    await tap("Cabin");
    expect(host.textContent).toContain("Bun missing");
    expect(button("Move").disabled).toBe(true);
    await tap("Back");

    await tap("Studio");
    expect(host.textContent).toContain("You move it");
    expect(button("Move").disabled).toBe(false);
    await tap("Move");
    await tap("Undo");
    expect(host.querySelector("h1")?.textContent).toBe("Review");
  } finally {
    await close();
  }
});

test("the read-only list dates the last number, separates failure from unknown and has no actions but Add", async () => {
  // each account row is a link to its page: the list needs a router, as the app's
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/accounts"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const scope = createScope();
  const at = new Date(Date.now() - 2 * 86400000).toISOString();
  const account: Login = {
    key: "fixture",
    name: "",
    harness: "claude",
    kind: "token",
    status: "notchecked",
    places: [
      {
        provider: "hidden",
        profileLabel: "Studio",
        server: "test",
        serverName: "Test",
        signedIn: null,
        enabled: true,
        leads: 1,
        chats: 0,
      },
    ],
    room: { source: "probe", left: 63, at, resetsAt: "" },
  };

  const render = async (room: Login["room"]) => {
    const book = {
      kind: "read" as const,
      home: "home",
      logins: [{ ...account, room }],
      servers: [],
      note: "",
    };
    await act(async () =>
      root.render(
        <ScopeProvider scope={scope}>
          <RouterContextProvider router={router}>
            <ReadAccounts book={book} />
          </RouterContextProvider>
        </ScopeProvider>,
      ),
    );
  };
  try {
    const github = {
      places: [],
      end: "Not checked",
      where: "",
      at: NaN,
      note: "",
      silent: false,
    } as const;
    scope.controller(githubNow).set([{ name: "@ann", ...github }]);
    await render(account.room);
    expect(host.textContent).toContain("2 d ago");
    expect(host.textContent).toContain("63% left");
    expect(host.textContent).toContain("Studio");
    expect(host.textContent).toContain("Not checked");

    // the only actions are to add another account
    expect([...host.querySelectorAll("button, input")].map((one) => one.textContent)).toEqual([
      "Add an account for Claude",
      "Add an account for GitHub",
      "Add an account for Cloudflare",
    ]);
    // the only targets are the rows, each to its page
    expect([...host.querySelectorAll("a")].map((one) => one.getAttribute("href"))).toEqual([
      "/accounts/fixture",
      "/accounts/%40ann",
    ]);
    expect(host.textContent).not.toMatch(/Move|Remove|Check now|hidden|Sample|Works/);
    await render({ ...account.room, failed: { at, why: "request failed: status 401" } });
    expect(host.textContent).toContain("Sign in again");
    expect(host.textContent).toContain("63% left");

    await render({ ...account.room, at: "undated" });
    expect(host.textContent).toContain("Not known");
    expect(host.textContent).not.toContain("%");
    await render({ ...account.room, left: null });
    expect(host.textContent).toContain("Not known");
    expect(host.textContent).not.toContain("ago");
  } finally {
    await act(async () => root.unmount());
    await scope.close();
    host.remove();
  }
});

test("project doer review includes only missions inheriting the project doer", async () => {
  const { host, close } = await open("low");
  const { menu, tap } = actions(host);
  try {
    await menu("Actions for Market", "Move");
    expect(host.textContent).toContain("3 missions");
    await tap("Doer · Claude");

    await tap("Codexann@example.com");
    expect(host.querySelector("h1")?.textContent).toBe("Review");
    expect(host.textContent).toContain("Receipts");
    expect(host.textContent).not.toMatch(/Orders|Stock|Postgres|After this turn/);
    expect(host.textContent).toContain("1 mission");
  } finally {
    await close();
  }
});

test("a project part overridden by every mission is information only", async () => {
  const previous = work.map((one) => one.doer);
  const { host, close } = await open("low");
  try {
    for (const one of work) one.doer = "codex";
    await actions(host).menu("Actions for Market", "Move");
    expect(host.textContent).toContain("Doer · Claude");

    expect(
      [...host.querySelectorAll("button")].some((node) =>
        node.textContent?.includes("Doer · Claude"),
      ),
    ).toBe(false);
    await actions(host).tap("Lead · Claude");
    expect(host.textContent).toContain("2 missions");
  } finally {
    work.forEach((one, index) => {
      one.doer = previous[index] ?? one.doer;
    });
    await close();
  }
});

test("token choices start with same kind first, stop at once and stay, and last only for the sample", async () => {
  const first = await open("low");
  const values = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLInputElement>("input[type=radio]:checked")].map(
      (input) => input.value,
    );
  const defaults = ["same-family-first", "interrupt", "stay"];

  try {
    const { host } = first;
    const disclosure = host.querySelector("details");
    if (!disclosure) throw Error("missing token choices");
    const summary = disclosure.querySelector("summary");

    expect(disclosure.open).toBe(false);
    expect(summary?.textContent).toContain("When tokens run out");

    await act(async () => summary?.click());
    expect(disclosure.open).toBe(true);
    expect(disclosure.querySelectorAll("fieldset")).toHaveLength(3);
    expect(values(host)).toEqual(defaults);

    for (const option of [
      "configured",
      "same-family-only",
      "ask",
      "after-turn",
      "interrupt",
      "return-after-turn",
    ]) {
      const radio = host.querySelector<HTMLInputElement>('input[value="' + option + '"]');
      await act(async () => radio?.click());
      expect(radio?.checked).toBe(true);
    }

    await act(async () => summary?.click());
    expect(summary?.textContent).toContain("Ask me");
    expect(values(host)).toEqual(["ask", "interrupt", "return-after-turn"]);

    await actions(host).menu("Actions for Market", "Move");
    await actions(host).tap("Cancel");
    expect(values(host)).toEqual(["ask", "interrupt", "return-after-turn"]);
  } finally {
    await first.close();
  }

  const fresh = await open("good");
  try {
    expect(values(fresh.host)).toEqual(defaults);
  } finally {
    await fresh.close();
  }
});

test("Ask me lists only affected missions once on the empty account", async () => {
  const { host, close } = await open("empty");
  try {
    const summary = host.querySelector("summary");
    await act(async () => summary?.click());
    expect(host.textContent).not.toContain("Waits on you");

    const pick = async (key: string) =>
      act(async () => host.querySelector<HTMLInputElement>('input[value="' + key + '"]')?.click());
    await pick("ask");
    expect(host.textContent?.match(/Waits on you/g)).toHaveLength(1);
    const account = actions(host).button("Claude, ann@example.com, 0% left");

    expect(account.textContent).toContain("Waits on you · Orders, Receipts");
    expect(account.textContent).not.toContain("Stock");
    await pick("configured");
    expect(host.textContent).not.toContain("Waits on you");
  } finally {
    await close();
  }
});
