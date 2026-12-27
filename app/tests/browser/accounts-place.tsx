import { Outlet } from "@tanstack/react-router";
import { expect } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import type { Login, LoginBook, LoginsFrame } from "@/paseo/account-contract";
import type { MissionUses } from "@/paseo/contract";
import type { GithubLogin, GithubPlace } from "@/paseo/github-contract";

type Follow = (send: (frame: LoginsFrame) => void, management: boolean) => Promise<void>;

/** A login of the fake book, read `age` minutes ago; `failed`: Paseo says its sign-in expired. */
export function fakeLogin(
  vendor: string,
  name: string,
  left: number | null,
  age: number,
  failed = false,
): Login {
  return {
    key: vendor + "-" + name.split("@")[0],
    name,
    harness: vendor,
    status: "notchecked",
    kind: "subscription",
    places: [
      {
        server: "home",
        serverName: "Loft",
        provider: vendor,
        signInLabel: name,
        enabled: true,
        signedIn: failed ? false : null,
        leads: 1,
        chats: 0,
      },
    ],
    room: {
      source: left === null ? "none" : "usage",
      left,
      at: new Date(Date.now() - age * 60_000).toISOString(),
      resetsAt: "",
    },
  };
}

/** A GitHub login on this server, asked "age" minutes ago; or with its own machines. */
export const fakeGithub = (
  name: string,
  works: boolean | null = true,
  age = 4,
  ...places: GithubPlace[]
): GithubLogin => {
  const at = new Date(Date.now() - age * 60_000).toISOString();
  return {
    name,
    places: places.length ? places : [{ server: "", serverName: "Loft", works, at }],
  };
};

/** The book of the Accounts tests: Claude three times (one ready to take work, one signed out), Codex. */
export function fakeBook(): LoginBook {
  const work = fakeLogin("claude", "work@example.com", 83, 2880);
  const old = fakeLogin("claude", "old@example.com", null, 0, true);
  return {
    kind: "read",
    home: "home",
    logins: [
      fakeLogin("claude", "ann@example.com", 12, 8),
      { ...work, status: "ready", places: [{ ...work.places[0]!, provider: "claude-work" }] },
      { ...old, places: [{ ...old.places[0]!, provider: "claude-old" }] },
      fakeLogin("codex", "ann@example.com", 40, 1),
    ],
    servers: [{ server: "home", name: "Loft", note: "" }],
    note: "",
  };
}

/**
 * The book after a read that one server did not answer, as the real server sends it: that server's rows stay as they
 * were, each with its time, and its line says why.
 */
export const silentBook = (book: LoginBook, server: string): LoginBook => ({
  ...book,
  servers: book.servers.map((one) =>
    one.server === server ? { ...one, note: "no answer in 5 s" } : one,
  ),
  logins: book.logins.map((login) => ({
    ...login,
    places: login.places.map((one) =>
      one.server === server ? { ...one, old: login.room.at } : one,
    ),
  })),
});

const slugs = [
  "Orders",
  "Stock",
  "Receipts",
  "Offers",
  "Prices",
  "Stores",
  "Returns",
  "Refunds",
  "Coupons",
  "Reviews",
  "Search",
  "Labels",
];

/**
 * Accounts in the app's frame (the Rail, the phone's bottom bar), with fakes only: a book (or a management book
 * that differs, as the real server's does), a mission per slug, and no probe. Its helpers tap rows as a person does.
 */
export async function openAccounts(
  given: {
    book?: LoginBook;
    managed?: LoginBook;
    /** gh's logins; none: @orchard, which works */
    github?: GithubLogin[];
    from?: string;
    leadProvider?: string;
    /** the reads of the logins, as each server answers; none: the book, whole */
    follow?: Follow;
    /** the daemon's answers a dialog's run needs, by method */
    calls?: Record<string, (args: readonly unknown[], server?: string) => unknown>;
    /** the leads on a linked server ("srv-far", named far), by slug: their status */
    farLeads?: Record<string, string>;
  } = {},
) {
  document.documentElement.dataset.onePlace = "1";

  const { routeTree } = await import("@/routes");
  const { Rail, PhonePlaces } = await import("@/shell/rail");
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <div data-frame className="group/frame flex h-dvh flex-col bg-background text-foreground">
        <div className="flex min-h-0 flex-1">
          <Rail />
          <main className="flex min-w-0 flex-1 flex-col overflow-x-clip">
            <Outlet />
          </main>
        </div>
        <PhonePlaces />
      </div>
    ),
  });

  const { openMission, mission } = await import("./mission-screen");
  const { loginsNow, probeNow, assignmentsNow } = await import("./paseo-side");
  const { githubActs, resetGithubActs } = await import("./github-side");
  const probed = { count: 0 };
  const before = probeNow.answer;
  probeNow.answer = () => {
    probed.count++;
    return { kind: "refused", why: "unexpected" };
  };

  loginsNow.book = given.book ?? fakeBook();
  loginsNow.githubAsked.length = 0;
  loginsNow.github = given.github ?? [fakeGithub("@orchard")];
  if (given.managed) loginsNow.managed = given.managed;
  if (given.follow) loginsNow.follow = given.follow;

  const uses: MissionUses = {
    project: "mission",
    missions: [],
    tools: [{ name: "Bun" }],
    unreachable: [],
    error: "",
  };
  assignmentsNow.answer = ({ project }) => ({ ...uses, project });

  const { element, close, router, tab, server, farOut } = await openMission(
    given.from ?? "/accounts",
    {
      fill: true,
      leads: { Orders: "running" },
      leadProvider: given.leadProvider,
      ...(given.calls ? { calls: given.calls } : {}),
      farLeads: given.farLeads,
      missions: slugs.map((slug) => mission(slug, [])),
    },
  );

  const main = () => {
    const one = element.querySelector("main");
    if (!one) throw Error("missing place");
    return one;
  };
  const rows = () => [...main().querySelectorAll<HTMLElement>("[data-row]")];
  const rowOf = (text: string) => {
    const found = rows().find((one) => one.textContent?.includes(text));
    if (!found) throw Error("no row " + text);
    return found;
  };
  const at = () => router.state.location.pathname;
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

  return {
    element,
    router,
    tab,
    server,
    /** the linked server's route is lost: its leads are not known until its hosts are read again */
    farOut,
    loginsNow,
    githubActs,
    probed,
    main,
    rows,
    rowOf,
    at,
    dialog,
    scroller: () => {
      const box = main().querySelector("h1")?.closest<HTMLElement>(".overflow-y-auto");
      if (!box) throw Error("no scroller");
      return box;
    },
    /** the list, read, with all its missions */
    atList: async () => {
      await expect.poll(at).toBe("/accounts");
      // The pending screen already has this URL. Let the route load before checking its rows.
      if (router.state.isLoading) {
        await new Promise<void>((resolve) => {
          const stop = router.subscribe("onResolved", () => {
            stop();
            resolve();
          });
        });
      }
      await expect.poll(() => main().textContent).toContain("Labels");
    },
    /** one account's page, by its key, read */
    atAccount: async (login: string, name: string) => {
      await router.navigate({ to: "/accounts/$login", params: { login } });
      await expect.poll(() => main().querySelector("h1")?.textContent).toBe(name);
    },
    /** a real tap at a place in the row, 8 px in from a side, 2 px in from the top or bottom */
    tap: async (one: HTMLElement, where: "left" | "right" | "top" | "bottom") => {
      one.scrollIntoView({ block: "center" });
      const box = one.getBoundingClientRect();
      const position = {
        left: { x: 8, y: box.height / 2 },
        right: { x: box.width - 8, y: box.height / 2 },
        top: { x: box.width / 2, y: 2 },
        bottom: { x: box.width / 2, y: box.height - 2 },
      }[where];
      await page.elementLocator(one).click({ position });
    },
    /** Escape shuts the dialog or sheet open */
    shut: async () => {
      await userEvent.keyboard("{Escape}");
      await expect.poll(dialog).toBeNull();
    },
    close: async () => {
      await close();
      routeTree.update({ component: frame });

      probeNow.answer = before;
      delete loginsNow.managed;
      delete loginsNow.overviewFails;
      delete loginsNow.follow;
      delete loginsNow.githubFollow;
      loginsNow.github = [];
      resetGithubActs();
      delete document.documentElement.dataset.onePlace;
      document.documentElement.classList.remove("dark");
    },
  };
}

export type Accounts = Awaited<ReturnType<typeof openAccounts>>;

export const sizes = [
  [390, 844],
  [1400, 900],
] as const;
