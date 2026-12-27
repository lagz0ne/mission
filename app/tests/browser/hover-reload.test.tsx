import {
  createMemoryHistory,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { drafts } from "@/paseo/outbox";
import { routeTree } from "@/routes";
import { shell } from "@/shell";
import { PageMissing } from "@/shell/loading";
import { stale } from "@/shell/stale";
import { AppError } from "@/shell/stale-error";

// Real links, routes, router cache and lazy components. Only the download is fake.
// Like Vite, announce the failure before the page import rejects.
const file = vi.hoisted(() => ({ missing: true, reads: 0 }));

vi.mock("@tanstack/react-router", async (original) => {
  const router = await original<typeof import("@tanstack/react-router")>();
  return {
    ...router,
    lazyRouteComponent: (_load: unknown, name: string) =>
      router.lazyRouteComponent(async () => {
        file.reads++;
        if (file.missing) {
          window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
          throw new PageMissing();
        }
        return {
          default: ({ children }: { children?: ReactNode }) => (
            <div>
              {name}
              {children}
            </div>
          ),
        };
      }),
  };
});

async function open(draft: boolean, saved = new Map<string, string>()) {
  file.reads = 0;
  file.missing = true;
  const seen = { reloads: 0 };

  const starting = createScope({
    capsules: [
      exits({ store: localStorage }),
      shell({ store: localStorage }),
      stale({
        store: {
          getItem: (key) => saved.get(key) ?? null,
          setItem: (key, value) => void saved.set(key, value),
        },
        tab: { reload: () => void seen.reloads++ },
        online: { onLine: true },
        workers: null,
      }),
    ],
  });

  const tab = await starting.ready;
  const words = tab.controller(drafts);
  if (draft) words.set(new Map([["lead", () => ({ text: "not sent" })]]));

  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <>
        <Link to="/terminals/$terminal" params={{ terminal: "test" }} search={{ space: "space" }}>
          Open
        </Link>
        <Link to="/m/$project/$slug" params={{ project: "test", slug: "reporter" }}>
          Mission
        </Link>
        <Outlet />
      </>
    ),
  });

  const router = createRouter({
    routeTree,
    context: { scope: starting },
    history: createMemoryHistory({ initialEntries: ["/tinker"] }),
    defaultPreload: "intent",
    defaultErrorComponent: AppError,
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    routeTree.update({ component: frame });
    await tab.close();
  });

  await expect.poll(() => host.textContent).toContain("Tinker base");
  const [terminal, mission] = host.querySelectorAll("a");
  if (!terminal || !mission) throw new Error("links missing");
  return { host, terminal, mission, seen, words, router };
}

test.each(["terminal", "mission"] as const)(
  "a failed %s hover leaves the chat and its draft alone",
  async (link) => {
    const view = await open(true);
    await userEvent.hover(view[link]);
    await expect.poll(() => file.reads).toBeGreaterThan(0);

    expect(view.seen.reloads).toBe(0);
    expect(view.host.querySelector("[role=alert]")).toBeNull();
    expect(view.words.get().get("lead")?.().text).toBe("not sent");
    expect(view.router.state.location.pathname).toBe("/tinker");
    await userEvent.unhover(view[link]);
  },
);

test("a real click with a draft offers Reload and leaves the words for Back", async () => {
  const view = await open(true);
  view.terminal.click();
  await expect.poll(() => view.host.textContent).toContain("This page could not open");
  expect(view.host.querySelector("button")?.textContent).toBe("Reload");
  expect(view.seen.reloads).toBe(0);

  view.router.history.back();
  await expect.poll(() => view.host.textContent).toContain("Tinker base");
  expect(view.words.get().get("lead")?.().text).toBe("not sent");
});

test("a real click after an update reloads once", async () => {
  const builds = new Map<string, string>();
  const view = await open(false, builds);
  view.mission.click();
  await expect.poll(() => view.seen.reloads).toBe(1);
  expect(builds.has("mission.reloaded")).toBe(true);
});

test("the same build cannot loop on another missing file", async () => {
  const view = await open(false, new Map([["mission.reloaded", ""]]));
  view.terminal.click();
  await expect.poll(() => view.host.textContent).toContain("This page could not open");
  expect(view.seen.reloads).toBe(0);
});

test.each(["terminal", "mission"] as const)(
  "a click retries the %s file after a failed preload",
  async (link) => {
    const view = await open(false);
    if (link === "terminal") view.terminal.focus();
    else await userEvent.hover(view.mission);
    await expect.poll(() => file.reads).toBeGreaterThan(0);

    const reads = file.reads;
    expect(view.seen.reloads).toBe(0);

    file.missing = false;
    view[link].click();
    await expect
      .poll(() => view.host.textContent)
      .toContain(link === "terminal" ? "TerminalScreen" : "MissionChat");

    expect(file.reads).toBeGreaterThan(reads);
    expect(view.seen.reloads).toBe(0);
  },
);
