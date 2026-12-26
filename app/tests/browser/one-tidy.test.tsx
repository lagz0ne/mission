import { Outlet } from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser/context";

import type { Login, LoginPlace } from "@/paseo/account-contract";
import type { MissionUses } from "@/paseo/contract";

import { fakeBook, openAccounts } from "./accounts-place";

import "@/style.css";

// one-place-tidy (the human, 12-24: "clean clutter ... what are those there, keep only essentials"; an account is
// known by its service and its sign-in). Fake accounts only: none is a real login.
const time = (at: Date) => at.toLocaleTimeString([], { timeStyle: "short" });

const dated = (at: Date) =>
  at.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + time(at);

test("Accounts and the account page use the device clock for resets, even after a zone change", async () => {
  const book = fakeBook();
  if (book.kind !== "read") throw Error("missing book");
  const login = book.logins[0]!;
  const soon = new Date(Date.now() + 2 * 3600_000);
  const later = new Date(Date.now() + 2 * 86400_000);
  login.room.resetsAt = soon.toISOString();
  login.room.windows = [
    { name: "Session", left: 12, resetsAt: soon.toISOString() },
    { name: "Week", left: 50, resetsAt: later.toISOString() },
  ];

  const device = cdp();
  const one = await openAccounts({ book });
  try {
    await one.atList();
    expect.soft(one.rowOf("12% left").textContent).toContain("Resets " + time(soon));
    await one.atAccount(login.key, "ann@example.com");
    await expect.poll(() => one.main().textContent).toContain("Session");
    expect.soft(one.main().textContent).toContain("Resets " + time(soon));
    expect.soft(one.main().textContent).toContain("Resets " + dated(later));

    await device.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Tokyo" });
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => one.main().textContent).toContain("Resets " + time(soon));
  } finally {
    await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    await one.close();
  }
});

test("Accounts keeps only the essentials, names each by its sign-in or machine, and says when an empty one comes back", async () => {
  document.documentElement.dataset.onePlace = "1";
  const { routeTree } = await import("@/routes");
  const frame = routeTree.options.component;
  routeTree.update({
    component: () => (
      <div className="flex h-dvh flex-col bg-background text-foreground">
        <main className="flex min-w-0 flex-1 flex-col overflow-x-clip">
          <Outlet />
        </main>
      </div>
    ),
  });
  const { openMission, mission } = await import("./mission-screen");
  const { loginsNow, assignmentsNow } = await import("./paseo-side");

  const stamp = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  // a window that comes back in two days, on the hour, in the viewer's own time
  const back = new Date(Date.now() + 2 * 86_400_000);
  back.setMinutes(0, 0, 0);
  const backWords = "Back " + dated(back);

  const place = (more: Partial<LoginPlace>): LoginPlace => ({
    server: "home",
    serverName: "Loft",
    provider: "claude",
    enabled: true,
    signedIn: null,
    leads: 0,
    chats: 0,
    ...more,
  });
  const login = (key: string, harness: string, more: Partial<Login>): Login => ({
    key,
    harness,
    name: "",
    kind: "subscription",
    status: "notchecked",
    room: { source: "none", left: null, at: "", resetsAt: "" },
    places: [place({ provider: harness })],
    ...more,
  });
  loginsNow.book = {
    kind: "read",
    home: "home",
    logins: [
      login("sub:ann", "claude", {
        places: [place({ signInLabel: "ann@example.com", leads: 1 })],
        room: { source: "usage", left: 0, at: stamp(5), resetsAt: back.toISOString() },
      }),
      // a token with no label of its own: its service and machine
      login("tok:aaa", "claude", {
        kind: "token",
        room: { source: "usage", left: 64, at: stamp(3), resetsAt: "" },
      }),
      // nothing at all: no sign-in, no reading, no work
      ...[1, 2, 3].map((at) => login("copilot/" + at, "copilot", {})),
      // no sign-in and no reading, but a Project chat uses it: it stays
      login("codex/used", "codex", { places: [place({ provider: "codex", chats: 1 })] }),
      // it failed to sign in: it stays
      login("codex/failed", "codex", {
        places: [place({ provider: "codex", serverName: "Cabin", signedIn: false })],
      }),
    ],
    servers: [{ server: "home", name: "Loft", note: "" }],
    note: "",
  };

  const lead = {
    id: "one",
    role: "lead",
    server: "home",
    serverName: "Loft",
    service: "claude",
    model: "claude-opus-5-6",
    login: "ann@example.com",
    room: { left: 0, at: stamp(5), failed: false, resetsAt: back.toISOString() },
    running: false,
  } as const;
  const uses: MissionUses = {
    project: "Market",
    missions: [{ mission: "Orders", agents: [lead] }],
    tools: [],
    unreachable: [],
    error: "",
  };
  assignmentsNow.answer = ({ project }) => ({ ...uses, project });

  const row = (slug: string) => ({ ...mission(slug, []), project: "Market" });
  const { element, close, router } = await openMission("/accounts", {
    fill: true,
    missions: [row("Orders")],
  });
  const shot = async (name: string, width: number) => {
    await document.fonts.ready;
    if (import.meta.env.VITE_SHOT) {
      await page.screenshot({ path: "../../.shots/tidy-" + name + "-" + width + ".png" });
    }
  };

  try {
    for (const [width, height] of [
      [390, 844],
      [1400, 900],
    ] as const) {
      await page.viewport(width, height);
      await router.navigate({ to: "/accounts" });
      await expect.poll(() => element.textContent).toContain("Orders");
      await shot("accounts", width);
      const main = element.querySelector("main");
      if (!main) throw Error("missing place");
      const text = main.textContent ?? "";

      // only the essentials: nothing of copilot, not even its heading
      expect(text).not.toMatch(/copilot|Account \d|Token \d/i);
      expect(text).toContain("ann@example.com");
      expect(text).toContain("Claude on Loft");
      expect(text).toContain("Codex on Loft");
      expect(text).toContain("Codex on Cabin");
      expect(text).toContain("Sign in again");
      // out: when it comes back, in the muted line under its name
      expect(text).toContain(backWords);
      expect(main.scrollWidth).toBeLessThanOrEqual(width);

      await page.getByRole("link", { name: /Orders/ }).click();
      await expect.poll(() => main.textContent).toContain("Opus 5.6");
      await shot("mission", width);
      expect(main.textContent).not.toContain("claude-opus-5-6");
      expect(main.textContent).toContain(backWords);
      // the model on its own line, whole: one line high
      const model = [...main.querySelectorAll("span")].find(
        (one) => one.textContent === "Opus 5.6",
      );
      if (!model) throw Error("missing model line");
      expect(getComputedStyle(model).display).toBe("block");
      expect(model.getBoundingClientRect().height).toBeLessThan(24);
      expect(main.scrollWidth).toBeLessThanOrEqual(width);
    }
  } finally {
    await close();
    routeTree.update({ component: frame });
    delete document.documentElement.dataset.onePlace;
  }
});
