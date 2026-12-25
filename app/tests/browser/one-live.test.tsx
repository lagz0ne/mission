import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Login } from "@/paseo/account-contract";

import "@/style.css";
import type { MissionUses } from "@/paseo/contract";

test("the live account page reads the ledger and assignments, with no actions or sample", async () => {
  document.documentElement.dataset.onePlace = "1";
  document.documentElement.classList.add("dark");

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
  const login = (vendor: string, name: string, left: number | null, age: number): Login => ({
    key: vendor + name,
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
        signedIn: null,
        leads: 1,
        chats: 0,
      },
    ],
    room: { source: left === null ? "none" : "usage", left, at: stamp(age), resetsAt: "" },
  });

  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [
      login("claude", "ann@example.com", 12, 8),
      login("claude", "work@example.com", 83, 2880),
      login("codex", "ann@example.com", null, 0),
    ],
    github: ["@orchard"],
    servers: [{ server: "home", name: "Loft", note: "" }],
    note: "",
  };

  const lead = {
    id: "one",
    role: "lead",
    server: "home",
    serverName: "Loft",
    service: "claude",
    model: "Opus",
    login: "ann@example.com",
    room: { left: 12, at: stamp(8), failed: false },
    running: false,
  } as const;
  const worker = {
    ...lead,
    id: "two",
    role: "doer",
    service: "codex",
    model: "Astra",
    room: null,
  } as const;

  const uses: MissionUses = {
    project: "Market",
    missions: [
      {
        mission: "Orders",
        agents: [lead, worker, { ...worker, id: "three", login: null, model: null }],
      },
    ],
    tools: [{ name: "gh", account: "orchard" }, { name: "Bun" }],
    unreachable: ["Cabin"],
    error: "",
  };
  assignmentsNow.answer = ({ project, mission }) => ({
    ...uses,
    project,
    missions: uses.missions.filter((row) => row.mission === mission),
  });

  const row = (slug: string) => ({ ...mission(slug, []), project: "Market" });
  const { element, close, router } = await openMission("/accounts", {
    fill: true,
    missions: [
      row("Orders"),
      { ...row("Stock"), host: "Cabin" },
      row("Receipts"),
      { ...row("Retired"), retired: stamp(9) },
      { ...row("Offers"), project: "Shop" },
    ],
  });

  const shot = async (name: string, width: number) => {
    await document.fonts.ready;
    expect(element.scrollWidth).toBeLessThanOrEqual(width);
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/one-live-" + name + "-" + width + ".png" });
    }
  };

  try {
    for (const [width, height] of [
      [390, 844],
      [1280, 900],
    ] as const) {
      await page.viewport(width, height);
      await expect.poll(() => element.textContent).toContain("Orders");
      const main = element.querySelector("main");
      if (!main) throw Error("missing place");

      expect(main.textContent).toContain("2 d ago");
      expect(main.textContent).toContain("12% left");
      expect(main.textContent).toContain("Not known");
      expect(main.textContent).toContain("Shop");
      expect(main.textContent).not.toMatch(/Retired|Add account|Move|Remove|Sample|Strategy/);

      const stock = page.getByRole("link", { name: /Stock/ });
      expect(stock.element().textContent).toContain("Last known");
      expect(main.querySelector('a[href="/accounts/manage"]')).not.toBeNull();
      await shot("accounts", width);

      await page.getByRole("link", { name: /Orders/ }).click();
      await expect.poll(() => main.textContent).toContain("Astra");
      expect(main.textContent).toContain("Doer 2");

      expect(main.textContent).toContain("GitHub");
      expect(main.textContent).toContain("orchard");
      expect(main.textContent).toContain("Bun");
      expect(main.textContent).toContain("Loft");
      expect(main.textContent).not.toMatch(/Move|Remove|Add|Cloudflare|Postgres|Sample|Works/);

      await shot("mission", width);
      await router.navigate({ to: "/accounts" });
      await expect.poll(() => main.textContent).toContain("Receipts");

      await stock.click();
      await expect.poll(() => main.textContent).toContain("Cabin");
      expect(main.textContent).toContain("Last known");
      expect(main.textContent).not.toContain("Astra");
      await shot("offline", width);
      await router.navigate({ to: "/accounts" });
    }

    expect(probes).toBe(0);
    // the last row, More: what only Manage accounts and Harnesses had
    await page.getByRole("link", { name: "More" }).click();
    await expect.poll(() => element.querySelector("[data-more]")).not.toBeNull();
    const more = element.querySelector("main")?.textContent ?? "";
    expect(more).toContain("New leads go to");
    expect(more).not.toContain("None.");
    // this fixture has no harness read: More says so, and draws no empty section
    expect(more).toContain("Couldn’t read harnesses.");
    await shot("more", 1280);

    // the old link still opens Harnesses
    await router.navigate({ to: "/harnesses" });
    await expect.poll(() => element.querySelector("main")?.textContent).toContain("Harnesses");

    expect(probes).toBe(0);
  } finally {
    await close();
    routeTree.update({ component: frame });
    probeNow.answer = before;
    delete document.documentElement.dataset.onePlace;
    document.documentElement.classList.remove("dark");
  }
});
