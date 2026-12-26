import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { type LoginBook, UNPAID } from "@/paseo/account-contract";

import { fakeBook, openAccounts, sizes } from "./accounts-place";

import "@/style.css";

// An account whose plan ended (the controller's heartbeat says so): a new sign-in does not help, a payment does.

const said =
  "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing";

/** Work is a token whose plan ended, as the server sends it; signedIn: Paseo says that its sign-in was refused too. */
function unpaidBook(signedIn: false | null): LoginBook {
  const book = fakeBook();
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  const [ann, work, ...rest] = book.logins;
  const check = { ok: false, why: said, at: Date.parse(at), by: "heartbeat" } as const;
  return {
    ...book,
    logins: [
      ann!,
      {
        ...work!,
        kind: "token",
        status: "unpaid",
        places: [{ ...work!.places[0]!, signedIn, check }],
        room: { left: null, resetsAt: "", source: "probe", at, failed: { why: UNPAID, at } },
      },
      ...rest,
    ],
  };
}

for (const signedIn of [null, false] as const) {
  test(
    "a plan that ended: the row says so, its page has Pay or renew and Check now — signed in: " +
      signedIn,
    async () => {
      const one = await openAccounts({ book: unpaidBook(signedIn) });
      const rows = () => one.rows().map((row) => row.textContent);

      try {
        for (const [width, height] of sizes) {
          await page.viewport(width, height);
          await one.router.navigate({ to: "/accounts" });
          await one.atList();
          const row = one.rowOf("work@example.com");
          expect(row.textContent).toBe("work@example.comPlan ended or unpaid");
          const words = row.querySelector("[data-end] .text-signal-text")!;
          // one line; two on a phone, where the name keeps its room and the row its height
          expect(words.getBoundingClientRect().height).toBeLessThan(width < 640 ? 44 : 24);
          expect(row.getBoundingClientRect().height).toBeLessThan(64);
          const name = row.querySelector(".truncate")!;
          expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
          // its words end where the other rows' ends do, and touch no name
          const right = (each: HTMLElement) =>
            Math.round(each.querySelector("[data-end]")!.getBoundingClientRect().right);
          expect(right(row)).toBe(right(one.rowOf("12% left")));
          expect(words.scrollWidth).toBeLessThanOrEqual(words.parentElement!.clientWidth);
          // the signed-out one asks for a sign-in as before
          expect(one.rowOf("old@example.com").textContent).toContain("Sign in again");
          if (import.meta.env.VITE_SHOT) {
            await page.screenshot({ path: `../../.shots/unpaid-list-${width}.png` });
          }

          await one.atAccount("claude-work", "work@example.com");
          await expect.poll(rows).toContain("Pay or renew");
          expect(rows().slice(0, 3)).toEqual([
            "ClaudePlan ended or unpaid",
            "Pay or renew",
            "Check now",
          ]);
          const pay = one.rowOf("Pay or renew");
          expect(pay.getAttribute("href")).toBe("https://claude.ai/settings/billing");
          expect(pay.getAttribute("target")).toBe("_blank");
          expect(pay.getAttribute("rel")).toContain("noopener");
          expect(one.main().textContent).not.toMatch(
            /Sign in again|% left|Move work here|Claude Code/,
          );
          if (import.meta.env.VITE_SHOT) {
            await page.screenshot({ path: `../../.shots/unpaid-page-${width}.png` });
          }
        }
      } finally {
        await one.close();
      }
    },
  );
}
