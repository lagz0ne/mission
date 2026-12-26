import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import type { CloudRow } from "@/paseo/cloudflare-contract";

import { fakeBook, fakeGithub, openAccounts } from "./accounts-place";
import { fakeMachine } from "./github-side";
import { cloudSide } from "./paseo-side";

import "@/style.css";

const day = 86400000;

for (const width of [390, 1400]) {
  test(
    "expiry by service and machine, with only imminent dates on Accounts at " + width,
    async () => {
      await page.viewport(width, width === 390 ? 844 : 900);
      const device = cdp();
      await device.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
      onTestFinished(async () => {
        await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
      });

      const now = Date.now();
      const soon = now + 14 * day;
      const later = Date.parse("2099-01-15T00:30:00Z");
      expect(new Date(later).getDate()).toBe(14);
      const date = (at: number) =>
        new Intl.DateTimeFormat([], { month: "short", day: "numeric" }).format(at);

      const distant = new Intl.DateTimeFormat([], { dateStyle: "medium" });
      const key = (name: string, domain: string, expires: number): CloudRow => ({
        id: crypto.randomUUID(),
        name,
        owned: false,
        accountId: "",
        works: expires > now,
        checked: now - 240000,
        issue: "",
        expires,
        accounts: [{ name: "Garden", id: "a".repeat(32), domains: [domain] }],
      });

      const shop = key("Shop", "shop.example", later);
      const keys = [
        key("Garden", "garden.example", soon),
        shop,
        key("Archive", "old.example", now - 181 * day),
      ];
      cloudSide.answer = () => ({ keys, projects: {}, error: "" });

      const place = (server: string, expires: number) => ({
        server,
        serverName: server || "Loft",
        works: true,
        at: new Date(now - 240000).toISOString(),
        expires,
      });
      const github = [
        fakeGithub("@juniper", true, 4, place("", later), place("Studio", soon)),
        fakeGithub("@orchard"),
        fakeGithub("@meadow", true, 4, place("", now - day)),
      ];

      const one = await openAccounts({ book: { ...fakeBook(), logins: [] }, github });
      one.githubActs.uses = {
        done: true,
        machines: [fakeMachine("Loft", ["juniper"]), fakeMachine("Studio", ["juniper"])],
      };

      const pictures = async (name: string) => {
        expect(one.main().scrollWidth).toBeLessThanOrEqual(one.main().clientWidth);
        if (!import.meta.env.VITE_SHOT) return;
        await document.fonts.ready;
        for (const theme of ["light", "dark"]) {
          document.documentElement.classList.toggle("dark", theme === "dark");
          await page.screenshot({
            path: "../../.shots/expiry-" + name + "-" + width + "-" + theme + ".png",
          });
        }
        document.documentElement.classList.remove("dark");
      };

      try {
        await one.atList();
        await expect.poll(() => one.main().textContent).toContain("Archive");
        for (const name of ["@juniper", "Garden"]) {
          expect.soft(one.rowOf(name).textContent).toContain("Ends " + date(soon));
        }
        for (const name of ["@orchard", "Shop"]) {
          expect(one.rowOf(name).textContent).not.toMatch(/Ends|Ended|never/i);
        }

        for (const name of ["@meadow", "Archive"]) {
          expect.soft(one.rowOf(name).textContent).toContain("Ended");
          expect.soft(one.rowOf(name).textContent).not.toContain("Works");
        }

        one.rowOf("@juniper").scrollIntoView({ block: "center" });
        await pictures("accounts");

        await one.atAccount("@juniper", "@juniper");
        await expect.poll(() => one.main().textContent).toContain("Signed in on");
        expect
          .soft(one.main().querySelector('[data-github-place="Studio"]')?.textContent)
          .toContain("Ends " + date(soon));
        expect
          .soft(one.main().querySelector('[data-github-place=""]')?.textContent)
          .toContain("Ends " + distant.format(later));
        await pictures("github");

        await one.atAccount("cloudflare:" + shop.id, shop.name);
        await expect.poll(() => one.main().textContent).toContain("Check again");
        expect(one.main().textContent).toContain("Ends " + distant.format(later));
        const status = one.rowOf("Checked");
        expect.soft(status.getBoundingClientRect().height).toBeLessThanOrEqual(60);
        expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
        await pictures("cloudflare");

        await one.atAccount("cloudflare:" + keys[2]!.id, "Archive");
        await expect
          .poll(() => one.main().textContent)
          .toContain("Ended " + distant.format(now - 181 * day));
        expect(one.rowOf("Checked").getBoundingClientRect().height).toBeLessThanOrEqual(60);
        await pictures("archive");
      } finally {
        delete cloudSide.answer;
        await one.close();
      }
    },
  );
}
