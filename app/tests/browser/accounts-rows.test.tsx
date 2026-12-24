import { Outlet, type AnyRoute } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import type { Login } from "@/paseo/account-contract";
import type { MissionUses } from "@/paseo/contract";

import "@/style.css";

// Accounts is one list of rows (the human, 12-24: "hard to skim, touchbox weird"): each row is 56 px at least, the
// whole row is the target, a GitHub row is not one, and Back finds the list where it was.
test("every Accounts row is one whole target of 56 px at least, at 390 and 1400, dark and light", async () => {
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
  let probes = 0;
  const before = probeNow.answer;
  probeNow.answer = () => {
    probes++;
    return { kind: "refused", why: "unexpected" };
  };

  const stamp = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const login = (
    vendor: string,
    name: string,
    left: number | null,
    age: number,
    failed = false,
  ): Login => ({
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
    room: { source: left === null ? "none" : "usage", left, at: stamp(age), resetsAt: "" },
  });

  loginsNow.book = {
    kind: "read",
    logins: [
      login("claude", "ann@example.com", 12, 8),
      {
        ...login("claude", "work@example.com", 83, 2880),
        status: "ready",
        places: [
          { ...login("claude", "work@example.com", 83, 2880).places[0]!, provider: "claude-work" },
        ],
      },
      login("claude", "old@example.com", null, 0, true),
      login("codex", "ann@example.com", 40, 1),
    ],
    github: ["@orchard"],
    servers: [{ server: "home", name: "Loft", note: "" }],
    note: "",
  };
  const uses: MissionUses = {
    project: "mission",
    missions: [],
    tools: [{ name: "Bun" }],
    unreachable: [],
    error: "",
  };
  assignmentsNow.answer = ({ project }) => ({ ...uses, project });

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
  const { element, close, router } = await openMission("/accounts", {
    fill: true,
    leads: { Orders: "running" },
    missions: slugs.map((slug) => mission(slug, [])),
  });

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
  const scroller = () => {
    const box = main().querySelector("h1")?.closest<HTMLElement>(".overflow-y-auto");
    if (!box) throw Error("no scroller");
    return box;
  };
  const at = () => router.state.location.pathname;
  const atList = async () => {
    await expect.poll(at).toBe("/accounts");
    await expect.poll(() => main().textContent).toContain("Labels");
  };
  // a real tap at a place in the row: the browser finds what is under that point
  const tap = async (one: HTMLElement, where: "left" | "right" | "top" | "bottom") => {
    one.scrollIntoView({ block: "center" });
    const box = one.getBoundingClientRect();
    const position = {
      left: { x: 8, y: box.height / 2 },
      right: { x: box.width - 8, y: box.height / 2 },
      top: { x: box.width / 2, y: 2 },
      bottom: { x: box.width / 2, y: box.height - 2 },
    }[where];
    await page.elementLocator(one).click({ position });
  };

  const seen: Record<string, number[]> = {};
  try {
    for (const theme of ["dark", "light"] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      for (const [width, height] of [
        [390, 844],
        [1400, 900],
      ] as const) {
        await page.viewport(width, height);
        await atList();
        expect(element.scrollWidth).toBeLessThanOrEqual(width);

        // every row: 56 px at least; the ends in one column
        const all = rows();
        seen[theme + " " + width] = all.map((one) =>
          Math.round(one.getBoundingClientRect().height),
        );
        for (const one of all) {
          expect(one.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
          expect(one.getBoundingClientRect().height).toBeLessThan(64);
        }
        const ends = new Set(
          [...main().querySelectorAll("[data-end]")].map((one) =>
            Math.round(one.getBoundingClientRect().right),
          ),
        );
        expect(ends.size).toBe(1);

        // an account row is a link to its page; the one account of Codex is the same row
        expect(rowOf("ann@example.com").tagName).toBe("A");
        expect(rowOf("40% left").getAttribute("href")).toBe("/accounts/codex-ann");
        expect(rowOf("Sign in again").getAttribute("href")).toBe("/accounts/claude-old");
        // GitHub has no page: no link, no chevron
        const github = rowOf("@orchard");
        expect(github.tagName).toBe("DIV");
        expect(github.querySelector(".lucide-chevron-right")).toBeNull();
        // a mission row: the service of its lead, no circle
        expect(rowOf("Orders").textContent).toContain("Claude");
        expect(main().querySelector(".lucide-circle-dot")).toBeNull();
        // a mission's name starts under its project's name, as an account's under its service's
        const nameAt = (one: HTMLElement) =>
          Math.round(one.querySelector("span.flex-1")!.getBoundingClientRect().left);
        expect(nameAt(rowOf("Orders"))).toBe(nameAt(rowOf("12% left")));
        const project = [...main().querySelectorAll("h3")].find(
          (one) => one.textContent === "mission",
        )!;
        const text = document.createRange();
        text.selectNodeContents(project.lastChild!);
        expect(nameAt(rowOf("Orders"))).toBe(Math.round(text.getBoundingClientRect().left));

        if (import.meta.env.VITE_SHOT) {
          scroller().scrollTop = 0;
          await document.fonts.ready;
          await page.screenshot({
            path: "../../.shots/accounts-rows-" + theme + "-" + width + ".png",
          });
          // one account and More, for the pictures
          for (const name of ["one", "more"] as const) {
            await (name === "one"
              ? router.navigate({ to: "/accounts/$login", params: { login: "claude-work" } })
              : router.navigate({ to: "/accounts/manage" }));
            await expect
              .poll(() => main().querySelector("[data-one-account], [data-more]"))
              .not.toBeNull();
            await expect.poll(() => main().textContent).not.toContain("Loading");
            await page.screenshot({
              path: "../../.shots/final-" + name + "-" + theme + "-" + width + ".png",
            });
          }
          await router.navigate({ to: "/accounts" });
          await atList();
        }
        if (theme === "light") continue;

        // the title line: Read again and Add, 44 px on a phone
        const read = main().querySelector<HTMLElement>('button[aria-label="Read again"]')!;
        const add = main().querySelector<HTMLElement>('button[aria-label="Add"]')!;
        for (const one of [read, add]) {
          const box = one.getBoundingClientRect();
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(width < 640 ? 44 : 36);
        }
        const book = loginsNow.book;
        loginsNow.book = { ...book, github: ["@orchard", "@pear"] };
        await tap(read, "left");
        await expect.poll(() => main().textContent).toContain("@pear");
        loginsNow.book = book;
        await tap(read, "right");
        await expect.poll(() => main().textContent).not.toContain("@pear");
        await tap(add, "left");
        await expect.poll(() => document.querySelector("[data-add-dialog]")).not.toBeNull();
        await userEvent.keyboard("{Escape}");
        await expect.poll(() => document.querySelector("[data-add-dialog]")).toBeNull();

        // a tap at each edge of a row opens what the row names
        for (const where of ["left", "right", "top", "bottom"] as const) {
          await tap(rowOf("Orders"), where);
          await expect.poll(at).toBe("/accounts/mission/Orders");
          await expect.poll(() => main().textContent).toContain("Bun");
          await tap(main().querySelector<HTMLElement>('a[aria-label="Back to accounts"]')!, "left");
          await atList();

          await tap(rowOf("Sign in again"), where);
          await expect.poll(at).toBe("/accounts/claude-old");
          await router.navigate({ to: "/accounts" });
          await atList();

          await tap(rowOf("12% left"), where);
          await expect.poll(at).toBe("/accounts/claude-ann");
          if (where === "left") {
            // one account is a page of Accounts: its room as the list says it, where it is signed in, its actions
            await expect
              .poll(() => main().querySelector("h1")?.textContent)
              .toBe("ann@example.com");
            expect(main().textContent).toContain("12% left");
            expect(main().querySelector("[data-place]")).not.toBeNull();
            expect(main().textContent).toContain("Pause");
            expect(main().querySelector("[data-accounts-tab]")).toBeNull();
            if (import.meta.env.VITE_SHOT) {
              await page.screenshot({ path: "../../.shots/accounts-one-" + width + ".png" });
            }
          }
          router.history.back();
          await atList();
        }
        // one account: only the list's card and row, every row 56 px at least, each action a whole row
        const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
        const shut = async () => {
          await userEvent.keyboard("{Escape}");
          await expect.poll(dialog).toBeNull();
        };
        await router.navigate({ to: "/accounts/$login", params: { login: "claude-work" } });
        await expect.poll(() => main().querySelector("h1")?.textContent).toBe("work@example.com");
        await expect.poll(() => main().textContent).toContain("Move work here");
        for (const one of rows()) {
          expect(one.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
        }
        // the cards keep the list's width: no band wider than the title line
        const column = main().querySelector("h1")!.parentElement!.getBoundingClientRect();
        for (const one of rows()) {
          const box = one.getBoundingClientRect();
          expect(box.left).toBeGreaterThanOrEqual(column.left - 1);
          expect(box.right).toBeLessThanOrEqual(column.right + 1);
        }
        expect(main().textContent).not.toMatch(
          /How it works|Where this login|No lead runs|Sign in again/,
        );
        expect(main().textContent).toContain("Signed in on");
        // a lead count shows only beside the lead rows it counts (the fixture's login read says 1 lead, its server
        // list none: the old page said "1 lead" beside "No lead runs on it")
        const leadRows = main().querySelectorAll('a[href^="/agents/"], a[href^="/hosts/"]').length;
        if (!leadRows) expect(main().textContent).not.toMatch(/\d+ leads?/);
        expect(main().querySelector("[data-main-action]")).toBeNull();
        await tap(rowOf("Move work here"), "left");
        await expect.poll(() => dialog()?.textContent).toContain("Move work to");
        await shut();
        await tap(rowOf("Pause"), "right");
        await expect.poll(() => dialog()?.textContent).toContain("Pause");
        await shut();
        await tap(rowOf("Remove"), "top");
        await expect.poll(() => dialog()?.textContent).toContain("Remove");
        await shut();
        await tap(rowOf("Defaults"), "bottom");
        await expect
          .poll(() => main().querySelector("[data-defaults-of]")?.checkVisibility())
          .toBe(true);
        // an account whose room reads: no sign-in asked
        await router.navigate({ to: "/accounts/$login", params: { login: "claude-ann" } });
        await expect.poll(() => main().querySelector("h1")?.textContent).toBe("ann@example.com");
        expect(main().textContent).not.toContain("Sign in again");
        // a failed sign-in: its row starts the sign-in, in the sheet Manage accounts has
        await router.navigate({ to: "/accounts/$login", params: { login: "claude-old" } });
        await expect.poll(() => main().querySelector("h1")?.textContent).toBe("old@example.com");
        const signIn = [...main().querySelectorAll<HTMLElement>("button[data-row]")].find(
          (one) => one.textContent === "Sign in again",
        )!;
        await tap(signIn, "bottom");
        await expect.poll(() => document.querySelector("[data-place-sheet]")).not.toBeNull();
        await shut();
        await page.elementLocator(main().querySelector<HTMLElement>("[data-place-menu]")!).click();
        await expect.poll(() => document.querySelector("[data-place-sheet]")).not.toBeNull();
        await shut();
        await router.navigate({ to: "/accounts" });
        await atList();

        // a tap on GitHub goes nowhere
        await tap(rowOf("@orchard"), "left");
        expect(at()).toBe("/accounts");

        // Enter on a row opens it
        rowOf("Stock").focus();
        await userEvent.keyboard("{Enter}");
        await expect.poll(at).toBe("/accounts/mission/Stock");
        router.history.back();
        await atList();

        // Back, by the arrow or by the browser, finds the list where it was
        const box = scroller();
        box.scrollTop = box.scrollHeight;
        await expect.poll(() => box.scrollTop).toBeGreaterThan(0);
        const top = box.scrollTop;
        const labels = rowOf("Labels");
        const started = performance.now();
        await page.elementLocator(labels).click();
        await expect.poll(() => main().textContent).toContain("Bun");
        const loaded = performance.now() - started;
        seen["mission shown in ms " + width] = [Math.round(loaded)];
        await page
          .elementLocator(main().querySelector<HTMLElement>('a[aria-label="Back to accounts"]')!)
          .click();
        await atList();
        await expect.poll(() => scroller().scrollTop).toBe(top);

        await page.elementLocator(rowOf("Labels")).click();
        await expect.poll(at).toBe("/accounts/mission/Labels");
        router.history.back();
        await atList();
        await expect.poll(() => scroller().scrollTop).toBe(top);
        scroller().scrollTop = 0;
      }
    }
    console.info("row heights", JSON.stringify(seen));
    expect(probes).toBe(0);
  } finally {
    await close();
    routeTree.update({ component: frame });
    probeNow.answer = before;
    delete document.documentElement.dataset.onePlace;
    document.documentElement.classList.remove("dark");
  }
});

// The loading place and the loaded page put the title in the same place: the page does not jump when it comes.
test("Accounts draws its title in the same place while it loads and once it has loaded", async () => {
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");
  const { openMission } = await import("./mission-screen");
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <main className="flex h-dvh flex-col">
        <Outlet />
      </main>
    ),
  });
  const all = (route: AnyRoute): AnyRoute[] => [
    route,
    ...((route.children as AnyRoute[] | undefined) ?? []).flatMap(all),
  ];
  const list = all(routeTree).find(
    (one) =>
      "path" in one.options &&
      one.options.path === "/" &&
      one.options.getParentRoute?.().options.path === "/accounts",
  );
  if (!list) throw Error("no Accounts list");
  const loader = list.options.loader;
  try {
    for (const [width, height] of [
      [390, 844],
      [1400, 900],
    ] as const) {
      await page.viewport(width, height);
      const held = Promise.withResolvers<void>();
      Object.assign(list.options, { loader: () => held.promise.then(() => undefined) });
      const { element, close } = await openMission("/accounts", { missions: [] });
      const place = () => {
        const one = element.querySelector("h1")?.getBoundingClientRect();
        return one ? [one.left, one.top, one.height].map(Math.round) : [];
      };
      try {
        await expect
          .poll(() => element.querySelector("[role=status]")?.textContent)
          .toBe("Loading accounts…");
        const loading = place();
        held.resolve();
        await expect.poll(() => element.textContent).toContain("Projects");
        expect(place()).toEqual(loading);
      } finally {
        Object.assign(list.options, { loader });
        await close();
      }
    }
  } finally {
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});
