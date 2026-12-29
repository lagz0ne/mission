import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { MissionRow } from "@/board/mission-row";
import { paseo } from "@/paseo";
import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import type { Daemon } from "@/paseo/daemon";
import { PhonePlaces } from "@/shell/rail";
import { termOwners } from "@/terms/contract";
import { OwnedTerms } from "@/terms/owned";
import { TermsScreen } from "@/terms/terms-screen";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

import "@/style.css";

// The terminals' place: every live terminal in one flat list, its owner or "unmanaged", a lead that waits there, its
// owner changed, handed over and back, ended, and a new one for a mission or a project; then a mission's own terminals
// at its chat and its lead marked on the board. Only the daemon is fake; the owners are kept in memory (paseo-side.ts).

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** The workspace of mission/app's lead. */
const workspace = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectId: "mission",
    projectDisplayName: "mission",
    projectRootPath: "/mission",
    workspaceDirectory: "/mission/w1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "w1",
    status: "idle",
    createdAt: "2026-12-16T08:00:00Z",
    metadata: { mission: { key: "mission/app" } },
  }),
);

/** A command too long for a row: its title, as the shell sets it to what runs. */
const LONG =
  "ssh -t deploy@example.invalid 'cd /srv/app && git pull --rebase && bun install && systemctl restart app'";

/** mission/app's lead, waiting on the human in t1. */
const lead = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/mission/w1",
      createdAt: "2026-12-16T08:00:00Z",
      updatedAt: "2026-12-16T08:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: "app" },
      pendingPermissions: [],
      metadata: { terminal: { id: "t1", workspace: "w1", name: "For you: sudo true" } },
    },
    project: { projectName: "mission" },
  }),
);

/** A mission of the project "mission". */
const mission = (slug: string, retired = ""): Mission => ({
  project: "mission",
  slug,
  legs: [],
  state: "now",
  last: "2026-12-16T08:00:00Z",
  focus: { leg: "", text: "", more: 0 },
  retired,
});

/** `fails`: the daemon calls that fail, as when Paseo is down. */
async function setUp(first: string, fails: string[] = [], extra: string[] = []) {
  const calls: string[] = [];
  let scratch = "";

  const terms: {
    id: string;
    name: string;
    workspaceId?: string;
    title?: string;
    createdAt: string;
  }[] = [
    { id: "t1", name: "Terminal 1", workspaceId: "w1", createdAt: "2026-12-16T07:00:00Z" },
    { id: "t2", name: "Terminal 2", title: LONG, createdAt: "2026-12-16T07:30:00Z" },
    ...extra.map((id) => ({
      id,
      name: "Terminal 3",
      title: LONG,
      createdAt: "2026-12-16T07:30:00Z",
    })),
  ];
  const fake = fakeLink(
    [lead],
    false,
    {
      host: async (server) => {
        if (server !== "srv-far" || fails.includes("host")) throw new Error("Host unavailable");
        if (fails.includes("empty")) return { spaces: [], entries: [] };
        return {
          spaces: [
            {
              ...workspace,
              id: "far-w",
              workspaceDirectory: "/far/work",
              metadata: { mission: { key: "mission/other" } },
            },
          ],
          entries: [],
        };
      },
      call: async (method, args, server) => {
        if (server) calls.push(server + " " + method + " " + JSON.stringify(args));
        calls.push(`${method} ${JSON.stringify(args)}`);
        if (fails.includes(method)) throw new Error("Paseo is down");

        if (method === "killTerminal" && fails.includes("refused")) {
          return { terminalId: args[0], success: false };
        }
        if (method === "killTerminal") {
          terms.splice(
            terms.findIndex((one) => one.id === args[0]),
            1,
          );
        }
        if (method === "createTerminal") {
          terms.push({ id: `t${terms.length + 3}`, name: String(args[1]), createdAt: "" });
        }

        const answers: Record<string, unknown> = {
          get createProjectDirectory() {
            const dir = z.object({ parentPath: z.literal("~"), name: z.string() }).parse(args[0]);
            scratch = (server ? "/away/" : "/local/") + dir.name;
            if (fails.includes("collision")) {
              return {
                directoryPath: scratch,
                error: "Already exists",
                errorCode: "directory_exists",
              };
            }
            return { directoryPath: scratch, error: null, errorCode: null };
          },
          createWorkspace: {
            workspace: { id: "scratch-w", workspaceDirectory: scratch },
            error: null,
          },
          listHosts: {
            self: { label: "Home" },
            hosts: [
              { serverId: "srv-far", label: "Away", enabled: true, status: "online" },
              { serverId: "srv-off", label: "Off", enabled: false, status: "offline" },
            ],
          },
          listTerminals: {
            terminals: [
              { id: server ? "privateAway" : "privateHome", name: PRIVATE_LOGIN },
              ...terms.filter((one) => (server ? one.name === "Remote" : one.name !== "Remote")),
            ],
            requestId: "r",
          },
          createTerminal: { terminal: terms.at(-1), error: null, requestId: "r" },
          killTerminal: { terminalId: args[0], success: true },
        };
        return answers[method];
      },
    },
    [workspace],
  );

  const api = board.api({
    implement: {
      "board.read": operation({
        label: "test.terms.read",
        input: boardApi["board.read"].input,
        run: () => ({ projects: [], asks: [] }),
      }),
      "mission.read": operation({
        label: "test.terms.detail",
        input: boardApi["mission.read"].input,
        run: () => ({ kind: "missing" }) as const,
      }),
      "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
        label: "test.terms.answer",
        input: boardApi["ask.answer"].input,
        run: () => ({ kind: "noted" }) as const,
      }),
      "mission.run": operation({
        label: "test.terms.run",
        input: boardApi["mission.run"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      ...noFirst,
      "doer.run": operation({
        label: "test.terms.doer",
        input: boardApi["doer.run"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "projects.read": operation({
        label: "test.terms.projects",
        input: boardApi["projects.read"].input,
        run: () => ({ projects: [{ name: "site", dir: "/site" }], parent: "" }),
      }),
      "project.add": operation({
        label: "test.terms.addProject",
        input: boardApi["project.add"].input,
        run: () => ({ kind: "failed", why: "not here" }) as const,
      }),
      "mission.page": operation({
        label: "test.terms.page",
        input: boardApi["mission.page"].input,
        run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
      }),
    },
  });

  const side = serverSide(fake.link);
  const server = await createScope({
    capsules: [
      exits({ store: localStorage }),
      board.live({ serve: true }),
      api,
      ...side.capsules,
      memory.server({ services: [board.live, board.api, ...side.services] }),
    ],
    presets: side.presets,
  }).ready;
  for (const one of [mission("app"), mission("other"), mission("old", "2026-12-15T08:00:00Z")]) {
    server.controller(missions).set(one);
  }
  server.controller(termOwners).set({
    id: "t1",
    owner: "mission/app",
    name: "Build",
    t: "2026-12-16T07:00:00Z",
    made: true,
    handedTo: "",
  });

  for (const id of extra) {
    server.controller(termOwners).set({
      id,
      owner: "mission/app",
      name: id === "t12347" ? "patient-sparrow" : "Terminal 3",
      t: "2026-12-16T07:00:00Z",
      made: true,
      handedTo: "",
    });
  }

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      board.api({ remote: memory.client }),
      ...tabSide(),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute({
    component: () => (
      <div data-frame className="flex min-h-0 flex-1 flex-col">
        <Outlet />
        <PhonePlaces />
      </div>
    ),
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/terminals",
    component: () => <TermsScreen />,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/terminals/$terminal",
    validateSearch: (search: Record<string, unknown>) => ({
      ...(typeof search.host === "string" ? { host: search.host } : {}),
      space: typeof search.space === "string" ? search.space : "",
    }),
    component: () => (
      <TermsScreen>
        <p data-open={one.useParams().terminal} />
      </TermsScreen>
    ),
  });
  // a mission's chat strip and its row on the board
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/m/app",
    component: () => (
      <>
        <OwnedTerms project="mission" slug="app" />
        <ul>
          <MissionRow project="mission" slug="app" />
        </ul>
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([list, one, chat]),
    history: createMemoryHistory({ initialEntries: [first] }),
  });

  const host = document.createElement("div");
  host.style.cssText =
    "display:flex;flex-direction:column;width:min(720px,100%);height:min(480px,100dvh)";
  document.body.append(host);
  const page = createRoot(host);

  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return {
    calls,
    host,
    router,
    owners: server.resolve(termOwners.where({})),
    /** a new mission on the board, as another agent makes one */
    add: (slug: string) => server.controller(missions).set(mission(slug)),
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      await tab.close();
      await server.close();
    },
  };
}

/** A row's part, as text. */
const part = (host: HTMLElement, id: string, name: string) =>
  host.querySelector(`[data-terminal=${id}] [data-term-${name}]`)?.textContent ?? null;

/** The element at `selector`, or the host when there is none (a click on it then does nothing a test waits for). */
const pick = (host: HTMLElement, selector: string): HTMLElement =>
  host.querySelector<HTMLElement>(selector) ?? host;

/** A button by its words. */
const button = (host: HTMLElement, words: string) =>
  [...host.querySelectorAll("button")].find((one) => one.textContent?.trim() === words) ?? host;

test("every live terminal in one list: its name, its owner or unmanaged, a lead waiting there; a tap opens it", async () => {
  const { calls, host, router, close } = await setUp("/terminals");

  await expect.poll(() => part(host, "t1", "name"), { timeout: 15_000 }).toBe("Build");
  expect(host.querySelector("[data-terminal^=private]")).toBeNull();
  expect(calls[0]).toBe("listTerminals []");
  expect(part(host, "t1", "owner")).toBe("mission/app");
  expect(part(host, "t1", "waits")).toBe("waits on you");
  // no name given (Paseo's "Terminal 2", its title the command): a name made from its id
  expect(part(host, "t2", "name")).toBe("brisk-seal");
  expect(part(host, "t2", "owner")).toBe("unmanaged");
  // under the name, one quiet line: whose, a lead waiting, and the command cut in the middle
  expect(part(host, "t1", "about")).toBe("sudo true");
  const cut = host.querySelector("[data-terminal=t2] [data-term-command]");
  expect(cut?.textContent).toMatch(/^ssh -t deploy.*….*restart app'$/);
  expect(cut?.getAttribute("title")).toBe(LONG);
  expect(part(host, "t2", "waits")).toBeNull();

  await userEvent.click(pick(host, "[data-terminal=t1] a"));
  await expect.poll(() => router.state.location.href).toBe("/terminals/t1?space=w1");
  expect(host.querySelector("[data-open]")?.getAttribute("data-open")).toBe("t1");

  expect(host.querySelector("[data-panes] [data-swipe] [data-open]")).toBeTruthy();
  expect(
    host.querySelector("nav[aria-label='Terminals menu'] [data-terminal=t1] a[aria-current=page]"),
  ).toBeTruthy();
  expect(host.querySelector("[data-panes] [role=separator]")).toBeTruthy();
  await close();
});

test.each([320, 390])(
  "a %ipx phone: a terminal name and quiet line stay inside the row",
  async (width) => {
    await browser.viewport(width, 844);
    const { host, router, close } = await setUp("/terminals", [], ["t4786", "t9406", "t12347"]);

    await expect
      .poll(() => part(host, "t4786", "name"), { timeout: 15_000 })
      .toBe("patient-sparrow");
    await expect.poll(() => part(host, "t4786", "piece")).toBe("786");
    expect(part(host, "t9406", "piece")).toBe("406");
    expect(part(host, "t12347", "piece")).toBeNull();
    expect(part(host, "t2", "piece")).toBeNull();

    const row = pick(host, "[data-terminal=t4786]");
    const piece = pick(row, "[data-term-piece]");
    expect(piece.getBoundingClientRect().right).toBeLessThanOrEqual(
      row.getBoundingClientRect().right,
    );
    expect(piece.scrollWidth).toBeLessThanOrEqual(piece.clientWidth);
    const name = pick(row, "[data-term-name]");
    expect(name.textContent).toBe("patient-sparrow");
    expect(name.clientWidth).toBeGreaterThan(0);
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    const about = pick(row, "[data-term-about]");
    expect(about).not.toBe(row);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    expect(about.getBoundingClientRect().right).toBeLessThanOrEqual(
      row.getBoundingClientRect().right,
    );

    await act(async () => {
      router.history.push("/m/app");
    });
    await expect
      .poll(() => host.querySelector("[data-owned-term=t4786]")?.textContent)
      .toBe("patient-sparrow");
    expect(host.querySelector("[data-owned-term] [data-term-piece]")).toBeNull();

    await close();
    await browser.viewport(1280, 800);
  },
);

test("from a row's menu: an owner set, handed to its mission and taken back, the terminal ended", async () => {
  const { calls, host, owners, close } = await setUp("/terminals");
  await expect.poll(() => part(host, "t2", "owner"), { timeout: 15_000 }).toBe("unmanaged");

  // an unmanaged one is handed to a mission with no owner given, and taken back
  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await userEvent.selectOptions(
    pick(host, "[aria-label='Mission to hand brisk-seal to']"),
    "mission/other",
  );
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "Hand over"));
  await expect.poll(() => part(host, "t2", "handed")).toBe(" handed to mission/other");
  expect(part(host, "t2", "owner")).toBe("unmanaged");
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "Take back"));
  await expect.poll(() => part(host, "t2", "handed")).toBeNull();

  // the owners to pick, in the menu still open: the missions not retired, then the projects
  const select = host.querySelector<HTMLSelectElement>("[aria-label='Owner of brisk-seal']");
  await expect
    .poll(() => [...(select?.options ?? [])].map((one) => one.value))
    .toEqual(["mission/app", "mission/other", "mission", "site"]);
  await userEvent.selectOptions(select ?? host, "site");
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "Set owner"));
  await expect.poll(() => part(host, "t2", "owner")).toBe("site");
  // adopted: a retire or a sweep never ends it
  expect(owners.get().find((one) => one.id === "t2")).toEqual(
    expect.objectContaining({ owner: "site", name: "Terminal 2", made: false }),
  );
  // a project's terminal has no lead to hand it to
  expect(button(pick(host, "[data-terminal=t2]"), "Hand over to site").tagName).not.toBe("BUTTON");

  // handed to its mission, then taken back
  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await userEvent.click(pick(host, "[aria-label='Menu of Build']"));
  await userEvent.click(button(host, "Hand over to mission/app"));
  await expect.poll(() => part(host, "t1", "handed")).toBe(" handed to mission/app");
  await userEvent.click(button(host, "Take back"));
  await expect.poll(() => part(host, "t1", "handed")).toBeNull();

  // ended: the daemon kills it, its owner goes, the list comes back without it
  await userEvent.click(pick(host, "[aria-label='Menu of Build']"));
  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "End terminal"));
  await expect.poll(() => host.querySelector("[data-terminal=t2]")).toBeNull();
  expect(calls).toContain('killTerminal ["t2"]');
  expect(owners.get().map((one) => one.id)).toEqual(["t1"]);

  await close();
});

test("a row's owner form that opens again shows the owner it has, and keeps it on Set owner", async () => {
  const { add, host, owners, router, close } = await setUp("/terminals");
  await expect.poll(() => part(host, "t2", "owner"), { timeout: 15_000 }).toBe("unmanaged");
  const select = () =>
    host.querySelector<HTMLSelectElement>("[aria-label='Owner of brisk-seal']") ?? undefined;
  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await expect.poll(() => select()?.options.length).toBe(4);
  await userEvent.selectOptions(select() ?? host, "mission/other");
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "Set owner"));
  await expect.poll(() => part(host, "t2", "owner")).toBe("mission/other");

  await act(async () => router.history.push("/m/app"));
  await expect.poll(() => host.querySelector("[data-terminal=t2]")).toBeNull();
  await act(async () => router.history.push("/terminals"));
  await expect.poll(() => part(host, "t2", "owner"), { timeout: 15_000 }).toBe("mission/other");
  await expect.poll(() => select()?.options.length).toBe(4);
  // a form that shows another one gives the terminal away on Set owner
  expect(select()?.value).toBe("mission/other");

  // a pick stays as the list grows under it, and is the one that is sent
  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await userEvent.selectOptions(select() ?? host, "mission");
  add("between");
  await expect.poll(() => select()?.options.length).toBe(5);
  expect(select()?.value).toBe("mission");
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "Set owner"));
  await expect.poll(() => owners.get().find((one) => one.id === "t2")?.owner).toBe("mission");
  await expect.poll(() => select()?.value).toBe("mission");
  await close();
});

test("End requires daemon confirmation before removing a row and its owner", async () => {
  const { host, owners, calls, close } = await setUp("/terminals", ["refused"]);
  try {
    await expect.poll(() => part(host, "t1", "name"), { timeout: 15_000 }).toBe("Build");
    await userEvent.click(pick(host, "[aria-label='Menu of Build']"));
    await userEvent.click(button(pick(host, "[data-terminal=t1]"), "End terminal"));

    await expect
      .poll(() => host.querySelector("[data-terminal=t1] [role=alert]")?.textContent)
      .toBe("Paseo did not confirm the terminal ended");
    expect(calls).toContain('killTerminal ["t1"]');
    expect(owners.get().map((one) => one.id)).toEqual(["t1"]);
  } finally {
    await close();
  }
});

test("a new terminal asks its owner: a mission's opens in its workspace, a project's in its folder, then opens", async () => {
  const { calls, host, router, owners, close } = await setUp("/terminals");
  await expect.poll(() => part(host, "t1", "name"), { timeout: 15_000 }).toBe("Build");

  await userEvent.click(button(host, "New terminal"));
  await userEvent.selectOptions(
    pick(document.body, "[aria-label='Owner of the new terminal']"),
    "mission/app",
  );
  await userEvent.click(button(document.body, "Open"));
  await expect.poll(() => router.state.location.href).toBe("/terminals/t5?space=w1");
  expect(calls).toContain('createTerminal ["/mission/w1","Terminal 3",null,{"workspaceId":"w1"}]');
  expect(owners.get().find((one) => one.id === "t5")).toEqual(
    expect.objectContaining({ owner: "mission/app", made: true }),
  );

  await act(async () => router.navigate({ to: "/terminals" }));
  await expect.poll(() => part(host, "t5", "owner")).toBe("mission/app");
  await userEvent.click(button(host, "New terminal"));
  await userEvent.selectOptions(
    pick(document.body, "[aria-label='Owner of the new terminal']"),
    "site",
  );
  await userEvent.click(button(document.body, "Open"));
  await expect.poll(() => router.state.location.href).toBe("/terminals/t6?space=");
  expect(calls).toContain('createTerminal ["/site","Terminal 4",null,{}]');

  // a mission with no workspace has no folder: it says so, and stays
  await act(async () => router.navigate({ to: "/terminals" }));
  await expect.poll(() => part(host, "t6", "owner")).toBe("site");
  await userEvent.click(button(host, "New terminal"));
  await userEvent.selectOptions(
    pick(document.body, "[aria-label='Owner of the new terminal']"),
    "mission/other",
  );
  await userEvent.click(button(document.body, "Open"));
  await expect
    .poll(() => document.querySelector("[role=dialog] [role=alert]")?.textContent)
    .toBe("No folder for mission/other: it has no workspace");
  expect(router.state.location.pathname).toBe("/terminals");

  await close();
});

test("Paseo cannot list, make or end one: each says why, and the list stays", async () => {
  const down = await setUp("/terminals", ["listTerminals"]);
  await expect
    .poll(() => down.host.querySelector("[role=alert]")?.textContent, { timeout: 15_000 })
    .toBe("Paseo is down");
  await down.close();

  const { host, router, owners, close } = await setUp("/terminals", [
    "createTerminal",
    "killTerminal",
  ]);
  await expect.poll(() => part(host, "t2", "name"), { timeout: 15_000 }).toBe("brisk-seal");
  await userEvent.click(button(host, "New terminal"));
  await userEvent.selectOptions(
    pick(document.body, "[aria-label='Owner of the new terminal']"),
    "mission/app",
  );
  await userEvent.click(button(document.body, "Open"));
  await expect
    .poll(() => document.querySelector("form [role=alert]")?.textContent)
    .toBe("Paseo is down");
  expect(router.state.location.pathname).toBe("/terminals");
  await userEvent.click(button(document.body, "Close"));

  await userEvent.click(pick(host, "[aria-label='Menu of brisk-seal']"));
  await userEvent.click(button(pick(host, "[data-terminal=t2]"), "End terminal"));
  await expect
    .poll(() => host.querySelector("[data-terminal=t2] [role=alert]")?.textContent)
    .toBe("Paseo is down");
  expect(host.querySelector("[data-terminal=t2]")).not.toBeNull();
  // not killed: no "end" line, its record stays
  expect(owners.get().map((one) => one.id)).toEqual(["t1"]);

  await close();
});

test("a mission's chat shows its own terminals; its lead waiting in one shows on the board as waiting on you", async () => {
  const { host, router, close } = await setUp("/m/app");

  await expect
    .poll(() => host.querySelector("[data-owned-term=t1]")?.textContent, { timeout: 15_000 })
    .toBe("Build");
  expect(host.querySelector("[data-owned-term=t2]")).toBeNull();
  await expect
    .poll(() => host.querySelector("[data-lead-waits]")?.textContent)
    .toBe("Lead waits on you in a terminal: Build");

  await userEvent.click(pick(host, "[data-owned-term=t1]"));
  await expect.poll(() => router.state.location.href).toBe("/terminals/t1?space=w1");

  await close();
});

test("New terminal targets the selected server even with no remote lead, and keeps it on the link", async () => {
  const { host, router, calls, owners, close } = await setUp("/terminals");
  try {
    await expect.poll(() => part(host, "t1", "name")).toBe("Build");
    await userEvent.click(button(host, "New terminal"));
    const page = document.body;
    const server = pick(page, "select[name=host]");
    await expect
      .poll(() => server.querySelector("option[value=srv-off]")?.hasAttribute("disabled"))
      .toBe(true);

    expect(server.querySelector("option")?.textContent).toBe("Home");
    await userEvent.selectOptions(server, "srv-far");
    await expect
      .poll(() => page.querySelector("option[value=far-w]")?.textContent)
      .toContain("mission/other");
    await userEvent.selectOptions(pick(page, "select[name=workspace]"), "far-w");
    expect(page.querySelector("[data-create] .font-mono")?.textContent).toBe("/far/work");
    await userEvent.fill(pick(page, "input[name=name]"), "Remote");
    await userEvent.click(button(page, "Open"));

    await expect.poll(() => router.state.location.pathname).toBe("/terminals/t5");
    expect(router.state.location.search).toMatchObject({ host: "srv-far", space: "far-w" });
    expect(calls).toContain(
      'srv-far createTerminal ["/far/work","Remote",null,{"workspaceId":"far-w"}]',
    );
    expect(calls.filter((one) => one.startsWith("createTerminal "))).toHaveLength(1);
    expect(owners.get().find((one) => one.id === "t5")?.owner).toBe("mission/other");

    await act(async () => router.navigate({ to: "/terminals" }));
    await expect
      .poll(() => host.querySelector("[data-terminal=t5] a")?.getAttribute("href"))
      .toContain("host=srv-far");
  } finally {
    await close();
  }
});

test.each([
  { destination: "home", server: "", prefix: "", home: "/local/" },
  {
    destination: "a linked host with no workspaces",
    server: "srv-far",
    prefix: "srv-far ",
    home: "/away/",
  },
])("Scratch opens an unowned terminal on $destination", async ({ server, prefix, home }) => {
  const { host, calls, owners, router, close } = await setUp("/terminals", ["empty"]);
  try {
    await expect.poll(() => part(host, "t1", "name")).toBe("Build");
    await userEvent.click(button(host, "New terminal"));
    const form = pick(document.body, "#new-terminal");
    if (server) await userEvent.selectOptions(pick(form, "select[name=host]"), server);
    expect(form.textContent).toContain("Scratch");
    await userEvent.click(pick(form, "input[name=scratch]"));

    expect(form.querySelector("select[name=workspace], select[name=owner]")).toBeNull();
    await userEvent.fill(pick(form, "input[name=name]"), "Shell");
    await userEvent.click(button(document.body, "Open"));
    await expect.poll(() => router.state.location.pathname).toBe("/terminals/t5");
    expect(router.state.location.search).toEqual({
      space: "scratch-w",
      ...(server ? { host: server } : {}),
    });

    const folder = calls.find((one) => one.startsWith(prefix + "createProjectDirectory "));
    const name = folder?.match(/\.mission-scratch-[0-9a-f-]+/)?.[0];
    expect(name).toBeTruthy();
    const dir = home + name;
    expect(calls.find((one) => one.startsWith(prefix + "createWorkspace "))).toContain(
      '"path":"' + dir + '"',
    );
    expect(calls).toContain(
      prefix + 'createTerminal ["' + dir + '","Shell",null,{"workspaceId":"scratch-w"}]',
    );
    expect(calls.filter((one) => one.startsWith("createTerminal "))).toHaveLength(1);

    expect(owners.get().some((one) => one.id === "t5")).toBe(false);
  } finally {
    await close();
  }
});

test.each([
  { problem: "createWorkspace", error: "Paseo is down", opened: true },
  { problem: "collision", error: "Already exists", opened: false },
])(
  "Scratch stops on a linked host after $problem without falling back to home",
  async ({ problem, error, opened }) => {
    const { host, calls, close } = await setUp("/terminals", [problem]);
    try {
      await expect.poll(() => part(host, "t1", "name")).toBe("Build");
      await userEvent.click(button(host, "New terminal"));
      const form = pick(document.body, "#new-terminal");
      await userEvent.click(pick(form, "input[name=scratch]"));
      await userEvent.selectOptions(pick(form, "select[name=host]"), "srv-far");

      await userEvent.click(button(document.body, "Open"));
      await expect.poll(() => form.querySelector("[role=alert]")?.textContent).toBe(error);
      expect(calls.some((one) => one.startsWith("srv-far createWorkspace "))).toBe(opened);
      expect(calls.some((one) => one.startsWith("createTerminal "))).toBe(false);
    } finally {
      await close();
    }
  },
);

test("Scratch reuses one workspace per host in the current tab", async () => {
  const { host, calls, router, close } = await setUp("/terminals");
  try {
    for (const [server, id] of [
      ["", "t5"],
      ["srv-far", "t6"],
      ["", "t7"],
    ]) {
      await expect.poll(() => part(host, "t1", "name")).toBe("Build");
      await userEvent.click(button(host, "New terminal"));
      const form = pick(document.body, "#new-terminal");
      if (server) await userEvent.selectOptions(pick(form, "select[name=host]"), server);
      await userEvent.click(pick(form, "input[name=scratch]"));

      await userEvent.click(button(document.body, "Open"));
      await expect.poll(() => router.state.location.pathname).toBe("/terminals/" + id);
      await act(async () => router.navigate({ to: "/terminals" }));
    }

    expect(calls.filter((one) => one.startsWith("createProjectDirectory "))).toHaveLength(2);
    expect(calls.filter((one) => one.startsWith("createWorkspace "))).toHaveLength(2);
    expect(calls.filter((one) => one.startsWith('createTerminal ["/local/'))).toHaveLength(2);
    expect(calls.filter((one) => one.startsWith('srv-far createTerminal ["/away/'))).toHaveLength(
      1,
    );
  } finally {
    await close();
  }
});

test("an unavailable linked workspace cannot create a terminal at home", async () => {
  const { host, calls, close } = await setUp("/terminals", ["host"]);
  try {
    await expect.poll(() => part(host, "t1", "name")).toBe("Build");
    await userEvent.click(button(host, "New terminal"));
    await userEvent.selectOptions(pick(document.body, "select[name=host]"), "srv-far");
    await expect
      .poll(() => document.querySelector("[role=dialog] [role=alert]")?.textContent)
      .toContain("Host unavailable");

    expect(button(document.body, "Open").hasAttribute("disabled")).toBe(true);
    expect(calls.some((one) => one.includes("createTerminal"))).toBe(false);
  } finally {
    await close();
  }
});

test("End requires daemon confirmation before closing the active detail from its phone menu", async () => {
  await browser.viewport(320, 700);
  const { host, router, close } = await setUp("/terminals/t1?space=w1");
  try {
    await expect.poll(() => part(host, "t1", "name")).toBe("Build");
    await userEvent.click(pick(host, "[data-phone-dock] [aria-label=Terminals]"));
    await userEvent.click(pick(host, "[aria-label='Menu of Build']"));
    await userEvent.click(button(pick(host, "[data-terminal=t1]"), "End terminal"));

    await expect.poll(() => router.state.location.pathname).toBe("/terminals");
    expect(host.querySelector("[data-open]")).toBeNull();
    expect(part(host, "t1", "name")).toBeNull();
  } finally {
    await close();
    await browser.viewport(1024, 768);
  }
});

test("the phone dock reveals the terminal list without replacing the current session", async () => {
  await browser.viewport(320, 700);
  const { host, router, close } = await setUp("/terminals/t1?space=w1");
  try {
    host.style.height = "100dvh";
    await expect.poll(() => part(host, "t1", "name")).toBe("Build");
    const detail = pick(host, "[data-open]");
    const dock = pick(host, "[data-phone-dock] [aria-label=Terminals]");
    const list = pick(host, "nav[aria-label='Terminals menu']");
    expect(getComputedStyle(list).visibility).toBe("hidden");

    await userEvent.click(dock);
    await expect.poll(() => getComputedStyle(list).visibility).toBe("visible");
    expect(list.scrollWidth).toBe(list.clientWidth);
    expect(pick(host, "[aria-label='New terminal']").getBoundingClientRect().bottom).toBeCloseTo(
      dock.getBoundingClientRect().top,
      -1,
    );

    await userEvent.click(dock);
    await expect.poll(() => getComputedStyle(list).visibility).toBe("hidden");
    expect(host.querySelector("[data-open]")).toBe(detail);
    expect(router.state.location.href).toBe("/terminals/t1?space=w1");
  } finally {
    await close();
  }
});
