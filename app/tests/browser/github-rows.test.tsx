import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { GithubFrame, GithubPlace } from "@/paseo/github-contract";

import { fakeGithub, openAccounts, sizes, type Accounts } from "./accounts-place";

// The GitHub logins on Accounts: each a row that says if the login works, and since when. All fake.

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const on = (
  serverName: string,
  works: boolean | null,
  minutes: number,
  silent = false,
): GithubPlace => ({
  server: serverName === "Loft" ? "" : serverName,
  serverName,
  works,
  at: works === null ? "" : ago(minutes),
  ...(silent ? { silent } : {}),
});

/** a second server with the same name */
const twin = (one: GithubPlace): GithubPlace => ({ ...one, server: one.server + "-2" });

/** a row's name, its small line, and its end */
const parts = (one: Accounts, name: string) => {
  const row = one.rowOf(name);
  const end = row.querySelector("[data-end]");
  const text = end?.previousElementSibling;
  return [text?.lastElementChild?.textContent, end?.textContent];
};

const pale = (one: Accounts, name: string) =>
  one.rowOf(name).querySelector("[data-end] > span")?.classList.contains("opacity-60");

for (const [width, height] of sizes) {
  test(
    "a GitHub login says if it works, since when, and where it does not — " + width,
    async () => {
      await page.viewport(width, height);
      const one = await openAccounts({
        github: [
          fakeGithub("@ann", true, 4, on("Loft", true, 4), on("Studio", true, 9)),
          fakeGithub("@ann-work", true, 4, on("Loft", true, 4), on("Studio", false, 4)),
          fakeGithub("@jo", true, 4, on("Studio", true, 180, true)),
          fakeGithub("@lee", true, 4, on("Loft", true, 4), on("Studio", true, 90, true)),
          fakeGithub("@kim", true, 4, on("Loft", true, 0), on("Studio", null, 0)),
          fakeGithub(
            "@twin",
            true,
            4,
            on("Loft", true, 4),
            twin(on("Studio", true, 4)),
            on("Studio", true, 4),
          ),
          fakeGithub("@new", null, 0, on("Loft", null, 0)),
          fakeGithub("@a-login-of-thirty-nine-signs-0123456789", false),
        ],
      });
      try {
        await one.atList();
        expect(parts(one, "@ann")).toEqual(["Loft, Studio · 9 min ago", "Works"]);
        expect(parts(one, "@ann-work")).toEqual(["Studio · 4 min ago", "Sign in again"]);
        expect(parts(one, "@jo")).toEqual(["Studio · 3 h ago · did not answer", "Works"]);
        expect(parts(one, "@lee")).toEqual([
          "Loft, Studio · 2 h ago · Studio did not answer",
          "Works",
        ]);
        expect(parts(one, "@kim")).toEqual(["Loft · just now · Not checked on Studio", "Works"]);
        // two servers of one name: it is said once
        expect(parts(one, "@twin")).toEqual(["Loft, Studio · 4 min ago", "Works"]);
        // only here: its machine is not named
        expect(parts(one, "@new")).toEqual(["", "Not checked"]);
        expect(parts(one, "@a-login")).toEqual(["4 min ago", "Sign in again"]);

        expect(["@ann", "@ann-work", "@jo"].map((name) => pale(one, name))).toEqual([
          false,
          false,
          true,
        ]);
        // the longest name is cut in its own line, and the word keeps its own
        const main = one.main();
        expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
        const end = one.rowOf("@a-login").querySelector("[data-end]")!.getBoundingClientRect();
        expect(end.height).toBeLessThan(28);
        expect(end.right).toBeLessThanOrEqual(width);

        if (import.meta.env.VITE_SHOT) {
          one.rowOf("@ann-work").scrollIntoView({ block: "center" });
          await page.screenshot({ path: "__shots__/github-rows-" + width + ".png" });
        }
      } finally {
        await one.close();
      }
    },
  );
}

test("the page opens with the logins as they were; each answer changes its row in place, and Read again asks at once", async () => {
  await page.viewport(390, 844);
  const told: { send?: (frame: GithubFrame) => void; end?: () => void } = {};
  const one = await openAccounts();
  try {
    await one.atList();
    expect(one.loginsNow.githubAsked).toEqual([{}]);

    one.loginsNow.githubFollow = (send) =>
      new Promise((done) => Object.assign(told, { send, end: done }));
    await one.tap(
      one.main().querySelector<HTMLElement>('button[aria-label="Read again"]')!,
      "left",
    );
    await expect.poll(() => told.send).toBeTruthy();
    expect(one.loginsNow.githubAsked).toEqual([{}, { fresh: true }]);
    // no answer yet: the row stays as it was
    expect(parts(one, "@orchard")).toEqual(["4 min ago", "Works"]);

    const tops = () => one.rows().map((row) => row.getBoundingClientRect().top);
    const before = tops();
    told.send?.({ logins: [fakeGithub("@orchard", false, 0)] });
    await expect.poll(() => parts(one, "@orchard")).toEqual(["just now", "Sign in again"]);
    expect(tops()).toEqual(before);
    told.end?.();
  } finally {
    told.end?.();
    await one.close();
  }
});

test("the first look waits for the logins as they were, never for a check; a read that is lost holds nothing", async () => {
  await page.viewport(390, 844);
  const { loginsNow } = await import("./paseo-side");
  const told: { send?: (frame: GithubFrame) => void; end?: () => void } = {};
  loginsNow.githubFollow = (send) =>
    new Promise((done) => Object.assign(told, { send, end: done }));
  const one = await openAccounts();
  try {
    await expect.poll(() => told.send).toBeTruthy();
    expect(one.main().textContent).toContain("Loading accounts…");
    told.send?.({ logins: [fakeGithub("@orchard", null, 0, on("Loft", null, 0))] });
    // its check still runs
    await one.atList();
    expect(parts(one, "@orchard")).toEqual(["", "Not checked"]);
  } finally {
    told.end?.();
    await one.close();
  }

  loginsNow.githubFollow = async () => {
    throw Error("out of reach");
  };
  const lost = await openAccounts();
  try {
    await lost.atList();
    expect(lost.main().textContent).not.toContain("GitHub");
  } finally {
    await lost.close();
  }
});
