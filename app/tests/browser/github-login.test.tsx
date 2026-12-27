import { expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { farMirror } from "@/paseo/bridge.server";
import { daemonReach } from "@/paseo/contract";
import { farLeads, farReach } from "@/paseo/far";
import { runRemove, setRemove } from "@/paseo/github-acts";
import type {
  GithubJob,
  GithubJobFrame,
  GithubPlace,
  GithubRemove,
  GithubRemoved,
  GithubSignIn,
  GithubUses,
} from "@/paseo/github-contract";

import { fakeGithub, openAccounts, sizes, type Accounts } from "./accounts-place";
import { fakeMachine } from "./github-side";

// What a tap on a GitHub login does (the human, 12-26: "build it as drawn, and warn when a mission works with the
// login"): its page, its options, sign in and remove. Every login and machine is made up; no gh runs.

const on = (serverName: string, works: boolean | null = true, silent = false): GithubPlace => ({
  server: serverName === "Loft" ? "" : serverName,
  serverName,
  works,
  at: new Date(Date.now() - 4 * 60_000).toISOString(),
  ...(silent ? { silent } : {}),
});

/** @ann on two machines, refused on Studio; @ann-work on both. Git pushes as @ann on Loft, as @ann-work on Studio. */
const two = () => [
  fakeGithub("@ann", true, 4, on("Loft"), on("Studio", false)),
  fakeGithub("@ann-work", true, 4, on("Loft"), on("Studio")),
];

const machines = (): GithubUses => ({
  done: true,
  machines: [
    fakeMachine("Loft", ["ann", "ann-work"], "ann", ["mission", "shop"]),
    fakeMachine("Studio", ["ann", "ann-work"], "ann-work", ["web"]),
  ],
});

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

const need = (selector: string) => {
  const one = find(selector);
  if (!one) throw Error("no " + selector);
  return one;
};

const words = (selector: string) => find(selector)?.textContent ?? "";
const said = () => words('[role="dialog"]');

const button = (name: string) => {
  const one = all("button, a").find(
    (one) => one.textContent === name || one.getAttribute("aria-label") === name,
  );
  if (!one) throw Error("no button " + name);
  return one;
};

const press = async (name: string) => {
  await expect.poll(() => button(name).matches(":disabled")).toBe(false);
  await page.elementLocator(button(name)).click();
};

/** One login's page, read. */
const atLogin = async (one: Accounts, name: string) => {
  await one.router.navigate({ to: "/accounts/$login", params: { login: name } });
  await expect.poll(() => one.main().querySelector("h1")?.textContent).toBe(name);
};

const openMenu = async (one: Accounts, name: string) => {
  if (window.innerWidth < 640) {
    await page.elementLocator(one.rowOf(name)).click({ button: "right" });
  } else {
    one.rowOf(name).focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  }
  await expect.poll(() => all('[role="menuitem"]').length).toBeGreaterThan(0);
  return all('[role="menuitem"]').map((item) => item.textContent);
};

const choose = (word: string) => {
  const item = all('[role="menuitem"]').find((one) => one.textContent === word);
  if (!item) throw Error("no option " + word);
  return page.elementLocator(item).click();
};

/** A job of the fake server: the frames told so far, and its later ones. */
const jobs = (one: Accounts) => {
  const told: {
    send: ((frame: GithubJobFrame) => void)[];
    cut?: (why: Error) => void;
    follows: string[];
  } = {
    send: [],
    follows: [],
  };
  let last: GithubJob | null = null;
  one.githubActs.start = () => ({ kind: "started", id: "job" });
  one.githubActs.follow = (id, send) => {
    told.follows.push(id);
    if (last) send({ job: last });
    return new Promise((done, failed) => {
      told.cut = failed;
      told.send = [
        (frame) => {
          send(frame);
          const { job } = frame;
          const over = !job || (job.kind === "remove" ? job.over : /done|failed/.test(job.state));
          if (over) done();
        },
      ];
    });
  };
  return {
    told,
    tell: async (job: GithubJob | null) => {
      last = job;
      await expect.poll(() => told.send.length).toBe(1);
      told.send[0]?.({ job });
    },
    /** the link is lost: what happens meanwhile is told when the job is followed again */
    lose: (meanwhile?: GithubJob) => {
      last = meanwhile ?? last;
      told.send = [];
      told.cut?.(Error("lost"));
    },
  };
};

const signing = {
  kind: "signin",
  id: "job",
  server: "Studio",
  serverName: "Studio",
  want: "ann",
} as const;

const code = (): GithubSignIn => ({
  ...signing,
  state: "code",
  code: "WDJB-MJHT",
  until: Date.now() + 13.5 * 60_000,
});

const removing = (over: boolean, ...machines: Partial<GithubRemoved>[]): GithubRemove => ({
  kind: "remove",
  id: "job",
  login: "ann",
  over,
  machines: machines.map((one) => ({
    server: "",
    serverName: "Loft",
    state: "waits",
    active: null,
    why: "",
    ...one,
  })),
});

const shot = async (name: string) => {
  if (!import.meta.env.VITE_SHOT) return;
  // a dialog that still comes in; the spinner never ends
  const ends = document
    .getAnimations()
    .filter((one) => Number.isFinite(Number(one.effect?.getComputedTiming().endTime)));
  await Promise.allSettled(ends.map((one) => one.finished));

  await page.screenshot({ path: "__shots__/github-" + name + ".png" });
};

const inside = (width: number) => {
  for (const one of all('main, [role="dialog"], [role="dialog"] *')) {
    expect(one.getBoundingClientRect().right).toBeLessThanOrEqual(width + 0.5);
  }
};

for (const [width, height] of sizes) {
  test(
    "a tap opens the login's page: its machines, who pushes with it, and what works now — " + width,
    async () => {
      await page.viewport(width, height);
      const one = await openAccounts({ github: two() });
      one.githubActs.uses = machines();
      try {
        await one.atList();
        await one.tap(one.rowOf("@ann"), "left");
        await expect.poll(() => decodeURIComponent(one.at())).toBe("/accounts/@ann");
        await expect.poll(() => words('[data-pushes="mission"]')).toContain("Orders works now");

        expect(one.main().querySelector("h1")?.textContent).toBe("@ann");
        expect(words('[data-github-place=""]')).toBe("LoftWorks · 4 min ago · Git pushes as it");
        expect(words('[data-github-place="Studio"]')).toBe("StudioSign in again · 4 min ago");
        expect(words('[data-pushes="mission"]')).toBe("missionLoft · Orders works now");
        expect(words('[data-pushes="shop"]')).toBe("shopLoft · No mission runs");
        // Studio pushes as the other login
        expect(find('[data-pushes="web"]')).toBeNull();
        expect(one.main().textContent).toContain("Sign in again on Studio");
        inside(width);
        await shot("page-" + width);

        // a mission that works there opens
        expect(
          need('[data-pushes="mission"] a, a[data-pushes="mission"]').getAttribute("href"),
        ).toBe("/accounts/mission/Orders");
        // the old settings page of the AI accounts is not asked for
        expect(one.loginsNow.asked.every((ask) => !ask.management)).toBe(true);
      } finally {
        await one.close();
      }
    },
  );

  test("Sign in again: the code to copy, the time left, and who signed in — " + width, async () => {
    await page.viewport(width, height);
    const one = await openAccounts({ github: two() });
    one.githubActs.uses = machines();
    const job = jobs(one);
    try {
      await one.atList();
      expect(await openMenu(one, "@ann")).toEqual(["Open", "Sign in again", "Remove"]);
      await shot("menu-" + width);
      await choose("Sign in again");

      // the machine that refuses it, with no question
      await expect.poll(() => one.githubActs.signs).toEqual([{ server: "Studio", login: "ann" }]);
      expect(said()).toContain("Sign in on Studio");
      await job.tell(code());
      await expect.poll(() => words("[data-code]")).toBe("WDJB-MJHT");
      expect(said()).toContain("sign in there as @ann");
      expect(said()).toContain("14 min left");
      const open = button("Open GitHub");
      expect(open.getAttribute("href")).toBe("https://github.com/login/device");
      expect(open.getAttribute("target")).toBe("_blank");
      expect(open.offsetHeight).toBeGreaterThanOrEqual(width === 390 ? 44 : 28);
      expect(button("Copy the code").offsetHeight).toBeGreaterThanOrEqual(width === 390 ? 44 : 24);
      inside(width);
      await shot("signin-" + width);

      await job.tell({ ...signing, state: "done", login: "ann", active: "ann-work" });
      await expect.poll(said).toContain("Signed in as @ann.");
      expect(said()).toContain("Git on Studio pushes as @ann-work.");
      // the list is asked again, only what changed
      await expect.poll(() => one.loginsNow.githubAsked.at(-1)).toEqual({});
      expect(one.loginsNow.githubAsked.length).toBe(2);
      await press("Close");
      await expect.poll(one.dialog).toBeNull();
      expect(one.githubActs.stops).toEqual([]);
    } finally {
      await one.close();
    }
  });

  test(
    "Remove: who pushes with it, the warning, who takes over, then each machine's end — " + width,
    async () => {
      await page.viewport(width, height);
      const one = await openAccounts({ github: two() });
      one.githubActs.uses = machines();
      const job = jobs(one);
      try {
        await one.atList();
        await openMenu(one, "@ann");
        await choose("Remove");
        await expect
          .poll(() => button("Remove from Loft and Studio").matches(":disabled"))
          .toBe(false);

        expect(words('[data-sign-out=""]')).toBe("LoftGit pushes as @ann");
        expect(words('[data-sign-out="Studio"]')).toBe("StudioGit pushes as @ann-work");
        expect(words('[data-pushes-on=""]')).toContain("missionOrders · Working now");
        expect(words('[data-pushes-on=""]')).toContain("shopNo mission runs");
        expect(find('[data-pushes-on="Studio"]')).toBeNull();
        expect(words("[data-warn]")).toBe("Orders works now. Its next push goes as @ann-work.");
        expect(need("[data-next] select, select[data-next]")).toHaveProperty("value", "ann-work");
        expect(said()).toContain("GitHub keeps this sign-in open until you end it there.");
        inside(width);
        await shot("remove-" + width);

        await press("Remove from Loft and Studio");
        await expect
          .poll(() => one.githubActs.removes)
          .toEqual([
            { login: "ann", machines: [{ server: "", next: "ann-work" }, { server: "Studio" }] },
          ]);
        const studio = { server: "Studio", serverName: "Studio" };
        await job.tell(
          removing(false, { state: "done", active: "ann-work" }, { ...studio, state: "running" }),
        );
        await expect.poll(() => need('[data-removed=""]').dataset.state).toBe("done");
        expect(words('[data-removed=""]')).toContain("Git pushes as @ann-work");
        expect(need('[data-removed="Studio"]').dataset.state).toBe("running");

        // the link is lost in the middle: what is done stays, and it says that it is not known what goes on
        job.lose(
          removing(
            true,
            { state: "done", active: "ann-work" },
            { ...studio, state: "unsure", why: "Studio did not answer." },
          ),
        );
        await expect.poll(said).toContain("Connection lost");
        expect(need('[data-removed=""]').dataset.state).toBe("done");
        // then it is taken up again by itself
        await expect
          .poll(() => need('[data-removed="Studio"]').dataset.state, { timeout: 5000 })
          .toBe("unsure");
        expect(words('[data-removed="Studio"]')).toContain("Not sure");
        expect(words('[data-removed="Studio"]')).toContain("Studio did not answer.");
        expect(said()).not.toContain("Connection lost");
        inside(width);
        await shot("removed-" + width);
        await press("Close");
        await expect.poll(one.dialog).toBeNull();
      } finally {
        await one.close();
      }
    },
  );
}

test("somebody else signed in: it says who, and not whom you asked for", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: two() });
  const job = jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Sign in again on Studio");
    await job.tell(code());
    await job.tell({ ...signing, state: "done", login: "bob", active: "ann-work" });
    await expect.poll(said).toContain("Signed in as @bob, not @ann.");
  } finally {
    await one.close();
  }
});

test("Add asks for the machine; with only one there is no question; a silent one cannot be picked", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: two() });
  one.githubActs.uses = {
    done: true,
    machines: [
      ...machines().machines.map((one) => ({ ...one, serverName: "Studio" })),
      { ...fakeMachine("link-harbor", []), serverName: "Studio" },
      { ...fakeMachine("Attic", []), state: "silent" },
    ],
  };
  const job = jobs(one);
  try {
    await one.atList();
    const rows = one.rows();
    const at = rows.indexOf(one.rowOf("Add an account for GitHub"));
    // the foot of the GitHub card
    expect(rows[at - 1]?.textContent).toContain("@ann-work");
    await one.tap(rows[at]!, "left");
    await expect.poll(() => all("[data-sign-on]").length).toBe(4);
    await expect.poll(() => words('[data-sign-on="Attic"]')).toContain("Did not answer");
    expect(need('[data-sign-on="Attic"]').matches(":disabled")).toBe(true);
    expect(one.githubActs.signs).toEqual([]);
    expect.soft(words('[data-sign-on=""]')).toContain("This server");
    expect.soft(words('[data-sign-on="Studio"]')).toContain("Linked server · Studio");
    expect.soft(words('[data-sign-on="link-harbor"]')).toContain("Linked server · harbor");
    await shot("add-390");

    await page.elementLocator(need('[data-sign-on="Studio"]')).click();
    await expect.poll(() => one.githubActs.signs).toEqual([{ server: "Studio" }]);
    await job.tell({ ...code(), want: "" });
    await expect.poll(() => words("[data-code]")).toBe("WDJB-MJHT");
    expect(said()).toContain("Sign in on Studio · Linked server · Studio");
    expect(said()).not.toContain("as @");

    // shutting the sheet ends the sign-in on its machine
    await one.shut();
    await expect.poll(() => one.githubActs.stops).toEqual(["job"]);

    one.githubActs.uses = { done: true, machines: machines().machines.slice(0, 1) };
    await one.tap(one.rowOf("Add an account for GitHub"), "left");
    await expect.poll(() => one.githubActs.signs.length).toBe(2);
    expect(one.githubActs.signs[1]).toEqual({ server: "" });
  } finally {
    await one.close();
  }
});

test("another sign-in on that machine: stop it and start this one; a refusal says why and tries again", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: two() });
  const answers = [
    { kind: "refused", why: "Another sign-in runs there now.", busy: "other" },
    { kind: "refused", why: "That server does not answer now." },
    { kind: "started", id: "job" },
  ] as const;

  const job = jobs(one);
  one.githubActs.start = () => answers[one.githubActs.signs.length - 1]!;
  try {
    await atLogin(one, "@ann");
    await press("Sign in again on Studio");
    await expect.poll(said).toContain("Another sign-in runs there now.");
    await press("Stop it and start this one");
    await expect.poll(() => one.githubActs.stops).toEqual(["other"]);
    await expect.poll(said).toContain("That server does not answer now.");
    await press("Try again");
    await job.tell(code());
    await expect.poll(() => words("[data-code]")).toBe("WDJB-MJHT");

    // the server started again: it knows of no such sign-in
    await job.tell(null);
    await expect.poll(said).toContain("The app started again, so this sign-in ended.");
    button("Try again");

    // the next sheet says nothing of it
    await one.shut();
    await one.router.navigate({ to: "/accounts" });
    await one.atList();
    await one.tap(one.rowOf("Add an account for GitHub"), "left");
    await expect.poll(said).toContain("Add a GitHub account");
    expect(said()).not.toContain("started again");
  } finally {
    await one.close();
  }
});

test("the app starts again in the middle of a remove: it says so, and Look again asks each machine now", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: two() });
  one.githubActs.uses = machines();

  const job = jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Remove");
    await press("Remove from Loft and Studio");
    await job.tell(
      removing(false, { state: "running" }, { server: "Studio", serverName: "Studio" }),
    );
    await expect.poll(() => need('[data-removed=""]').dataset.state).toBe("running");

    // shut while it runs: it goes on, and Remove shows it again
    await one.shut();
    await press("Remove");
    expect(need('[data-removed=""]').dataset.state).toBe("running");
    expect(one.githubActs.removes.length).toBe(1);

    await job.tell(null);
    await expect.poll(said).toContain("The app started again, so the rest is not known.");

    const reads = one.githubActs.usesReads;
    await press("Look again");
    await expect.poll(said).toContain("Sign out on");
    expect(one.githubActs.usesReads).toBeGreaterThan(reads);
  } finally {
    await one.close();
  }
});

test("nobody left on a machine: it says that pushes will fail; two others: the human picks", async () => {
  await page.viewport(390, 844);
  const github = [
    fakeGithub("@ann", true, 4, on("Loft"), on("Studio")),
    fakeGithub("@bo", true, 4, on("Studio")),
    fakeGithub("@cy", true, 4, on("Studio", false)),
  ];

  const one = await openAccounts({ github });
  one.githubActs.uses = {
    done: true,
    machines: [
      fakeMachine("Loft", ["ann"], "ann", ["mission"]),
      fakeMachine("Studio", ["ann", "bo", "cy"], "ann", ["web"]),
    ],
  };
  jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Remove");
    await expect
      .poll(() => words('[data-warn=""]'))
      .toBe("To keep pushing on Loft, sign in with another login first. Orders works now.");
    expect(button("Remove from Loft and Studio").matches(":disabled")).toBe(true);

    const select = need('select[data-next="Studio"]');
    expect([...select.querySelectorAll("option")].map((one) => one.textContent)).toEqual([
      "Pick a login",
      "@bo",
      "@cy · Sign in again",
    ]);
    expect(need('option[value="cy"]')).toHaveProperty("disabled", true);
    await shot("remove-alone-390");
    await userEvent.selectOptions(select, "bo");
    await press("Remove from Loft and Studio");
    await expect
      .poll(() => one.githubActs.removes)
      .toEqual([
        {
          login: "ann",
          machines: [
            { server: "", alone: true },
            { server: "Studio", next: "bo" },
          ],
        },
      ]);
  } finally {
    await one.close();
  }
});

test("a machine that does not answer has no tick; one that still reads holds the button; one through two Paseos is one", async () => {
  await page.viewport(390, 844);
  const github = [
    fakeGithub("@ann", true, 4, on("Loft"), on("Studio", true, true), on("Attic", true)),
  ];

  const one = await openAccounts({ github });
  const told: { send?: (frame: GithubUses) => void } = {};
  one.githubActs.usesFollow = (send) =>
    new Promise(() => {
      told.send = send;
    });
  jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Remove");
    const loft = fakeMachine("Loft", ["ann", "bo"], "bo");
    const attic = fakeMachine("Attic", ["ann"], "ann");
    const reads = { ...attic, state: "reading" as const, logins: [], active: "" };
    await expect.poll(() => told.send).toBeTruthy();
    // Studio is a second Paseo of Loft's machine
    told.send?.({ done: false, machines: [{ ...loft, also: ["Studio"] }, reads] });
    await expect.poll(() => words('[data-sign-out=""]')).toBe("LoftGit pushes as @bo");
    expect(all("[data-sign-out]").length).toBe(2);
    expect(words('[data-sign-out="Attic"]')).toBe("AtticReading…");
    expect(button("Remove from Loft and Attic").matches(":disabled")).toBe(true);

    told.send?.({
      done: true,
      machines: [
        { ...loft, also: ["Studio"] },
        { ...reads, state: "silent" },
      ],
    });
    await expect.poll(() => words('[data-sign-out="Attic"]')).toBe("AtticDid not answer");
    expect(need('[data-sign-out="Attic"] input').matches(":disabled")).toBe(true);
    await press("Remove from Loft");
    await expect
      .poll(() => one.githubActs.removes)
      .toEqual([{ login: "ann", machines: [{ server: "" }] }]);
  } finally {
    await one.close();
  }
});

test("signed out everywhere: Close goes back to the list; from a machine's options only that one is ticked", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: two() });
  one.githubActs.uses = machines();
  const job = jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Options for Studio");
    await expect
      .poll(() => all('[role="menuitem"]').map((item) => item.textContent))
      .toEqual(["Sign in again", "Remove"]);
    await choose("Remove");
    await press("Remove from Studio");
    await expect
      .poll(() => one.githubActs.removes)
      .toEqual([{ login: "ann", machines: [{ server: "Studio" }] }]);

    one.loginsNow.github = [fakeGithub("@ann-work")];
    await job.tell(
      removing(true, { server: "Studio", serverName: "Studio", state: "done", active: "ann-work" }),
    );
    await expect.poll(() => need('[data-removed="Studio"]').dataset.state).toBe("done");
    await expect.poll(() => one.loginsNow.githubAsked.length).toBeGreaterThan(1);
    await press("Close");
    await expect.poll(one.at).toBe("/accounts");
  } finally {
    await one.close();
  }
});

/** @ann on a linked server that pushes as her; @bo is there too. */
const farAnn = (): Parameters<typeof openAccounts>[0] => ({
  github: [
    fakeGithub("@ann", true, 4, { ...on("far"), server: "srv-far" }),
    fakeGithub("@bo", true, 4, { ...on("far"), server: "srv-far" }),
  ],
  farLeads: { Stock: "running" },
});

const farUses = (): GithubUses => ({
  done: true,
  machines: [
    { ...fakeMachine("far", ["ann", "bo"], "ann", ["mission", "shop"]), server: "srv-far" },
  ],
});

const notKnown = "Not known if a mission works there now";

test("a linked machine whose leads are not known says so, on the page and in Remove, and warns again when they are back", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts(farAnn());
  one.githubActs.uses = farUses();
  jobs(one);
  try {
    await atLogin(one, "@ann");
    const row = () => words('[data-pushes="mission"]');
    const other = () => words('[data-pushes="shop"]');
    await expect.poll(row).toBe("missionfar · Stock works now");
    expect(other()).toBe("shopfar · No mission runs");

    // its route is lost, gh there still answers: nothing says that no mission runs
    one.farOut();
    await expect.poll(row).toBe("missionfar · " + notKnown);
    expect(other()).toBe("shopfar · " + notKnown);
    await shot("not-known-page-390");

    await press("Remove");
    const box = () => words('[data-pushes-on="srv-far"]');
    const warn = () => words("[data-warn]");
    await expect.poll(warn).toBe(notKnown + ".");
    expect(box()).toContain("mission" + notKnown);
    expect(box()).toContain("shop" + notKnown);
    // the human decides
    expect(button("Remove from far").matches(":disabled")).toBe(false);
    await shot("not-known-remove-390");

    // the server reads its hosts again: the leads are back, with the dialog open
    await (await one.server.resolve(farMirror)).read();
    await expect.poll(warn).toBe("Stock works now. Its next push goes as @bo.");
    expect(box()).toContain("missionStock · Working now");
    expect(box()).toContain("shopNo mission runs");
    await one.shut();
    await expect.poll(row).toBe("missionfar · Stock works now");
  } finally {
    await one.close();
  }
});

test("a linked machine whose leads have not come yet is not known, never without a mission", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts(farAnn());
  one.githubActs.uses = farUses();
  try {
    await atLogin(one, "@ann");
    const row = () => words('[data-pushes="mission"]');
    await expect.poll(row).toBe("missionfar · Stock works now");

    // as after the app starts: the server is listed, its agents are not told yet
    const leads = one.server.controller(farLeads);
    const hosts = one.server.controller(farReach);
    const [stock] = leads.get();
    if (!stock) throw Error("no lead there");

    hosts.set({ far: { server: "srv-far", listed: true, reach: "unread" } });
    leads.delete({ id: stock.agent.id });
    await expect.poll(row).toBe("missionfar · " + notKnown);

    leads.set(stock);
    hosts.set({ far: { server: "srv-far", listed: true, reach: "on" } });
    await expect.poll(row).toBe("missionfar · Stock works now");
  } finally {
    await one.close();
  }
});

test("this server with its Paseo out of reach is not known either, also with nobody left to push as", async () => {
  await page.viewport(390, 844);
  const one = await openAccounts({ github: [fakeGithub("@ann", true, 4, on("Loft"))] });
  one.githubActs.uses = {
    done: true,
    machines: [fakeMachine("Loft", ["ann"], "ann", ["mission", "shop"])],
  };
  jobs(one);
  try {
    await atLogin(one, "@ann");
    const row = () => words('[data-pushes="mission"]');
    await expect.poll(row).toBe("missionLoft · Orders works now");

    const reach = one.server.controller(daemonReach);
    reach.set("out");
    await expect.poll(row).toBe("missionLoft · " + notKnown);

    await press("Remove");
    const alone = "To keep pushing on Loft, sign in with another login first. ";
    await expect.poll(() => words("[data-warn]")).toBe(alone + notKnown + ".");

    reach.set("on");
    await expect.poll(() => words("[data-warn]")).toBe(alone + "Orders works now.");
  } finally {
    await one.close();
  }
});

test("Remove leaves an unchecked replacement for the person to choose", async () => {
  const github = [fakeGithub("@ann"), fakeGithub("@bo", null)];
  const one = await openAccounts({ github });
  one.githubActs.uses = { done: true, machines: [fakeMachine("Loft", ["ann", "bo"])] };
  jobs(one);
  try {
    await atLogin(one, "@ann");
    await press("Remove");
    await expect.poll(() => words("select[data-next]")).toContain("@bo · Not checked");

    const select = need("select[data-next]");
    expect(select).toHaveProperty("value", "");
    expect(button("Remove from Loft").matches(":disabled")).toBe(true);

    await userEvent.selectOptions(select, "bo");
    await press("Remove from Loft");
    await expect
      .poll(() => one.githubActs.removes)
      .toEqual([{ login: "ann", machines: [{ server: "", next: "bo" }] }]);
  } finally {
    await one.close();
  }
});

test("a silent GitHub machine is named beside known projects and never counted as none", async () => {
  const one = await openAccounts({ github: two() });
  const silent = { ...fakeMachine("Studio", []), state: "silent" as const };
  one.githubActs.uses = {
    done: true,
    machines: [fakeMachine("Loft", ["ann", "ann-work"], "ann", ["shop"]), silent],
  };
  try {
    await atLogin(one, "@ann");
    await expect.poll(() => one.main().textContent).toContain("Couldn’t check Studio");
    expect(words('[data-pushes="shop"]')).toContain("shop");

    await atLogin(one, "@ann-work");
    await expect.poll(() => one.main().textContent).toContain("Couldn’t check Studio");
    expect(one.main().textContent).not.toContain("No project pushes with it");
  } finally {
    await one.close();
  }
});

test("Pushes follows Studio even before the login list knows Ann is there", async () => {
  const one = await openAccounts({ github: [fakeGithub("@ann")] });
  const told: { send?: (frame: GithubUses) => void } = {};
  one.githubActs.usesFollow = (send) =>
    new Promise(() => {
      told.send = send;
    });

  const loft = fakeMachine("Loft", ["bo"]);
  const studio = fakeMachine("Studio", ["ann"], "ann", ["web"]);
  const text = () => one.main().textContent;

  try {
    await atLogin(one, "@ann");
    await expect.poll(() => told.send).toBeTruthy();

    told.send?.({ done: false, machines: [loft, { ...studio, state: "reading" }] });
    await expect.poll(() => words('[data-github-place=""]')).toContain("Loft");

    told.send?.({ done: true, machines: [loft, { ...studio, state: "silent" }] });
    await expect.poll(text).toContain("Couldn’t check Studio");

    told.send?.({ done: false, machines: [loft, { ...studio, state: "reading" }] });
    await expect.poll(text).toContain("Reading…");
    expect(text()).not.toContain("No project pushes with it");

    told.send?.({ done: true, machines: [loft, studio] });
    await expect.poll(() => words('[data-pushes="web"]')).toContain("webStudio");

    told.send?.({ done: false, machines: [loft] });
    await expect.poll(text).toContain("Reading…");

    told.send?.({ done: true, machines: [loft] });
    await expect.poll(text).toContain("No project pushes with it");
  } finally {
    await one.close();
  }
});

test.each(["refused", "ended"])(
  "Remove cannot submit the %s replacement even from an old selection",
  async (kind) => {
    const bo = kind === "refused" ? on("Loft", false) : { ...on("Loft"), expires: Date.now() - 1 };
    const one = await openAccounts({
      github: [fakeGithub("@ann"), fakeGithub("@bo", true, 4, bo)],
    });
    one.githubActs.uses = { done: true, machines: [fakeMachine("Loft", ["ann", "bo"])] };
    one.githubActs.start = () => ({ kind: "refused", why: "Unexpected remove" });

    try {
      await atLogin(one, "@ann");
      await press("Remove");
      await expect.poll(said).toContain("Then push as");

      one.tab.run(setRemove, { input: { next: { server: "", login: "bo" } } });
      await one.tab.run(runRemove);

      expect(one.githubActs.removes).toEqual([]);
      expect(button("Remove from Loft").matches(":disabled")).toBe(true);
      expect(said()).toContain("Sign in again with another login on Loft first.");
    } finally {
      await one.close();
    }
  },
);

test("a connecting server without an id keeps Pushes from reporting none", async () => {
  const one = await openAccounts({ github: [fakeGithub("@ann")] });
  one.githubActs.uses = {
    machines: [fakeMachine("Loft", ["ann"])],
    done: true,
    unanswered: ["Studio"],
  };

  try {
    await atLogin(one, "@ann");
    await expect.poll(() => one.main().textContent).toContain("Couldn’t check Studio");
    expect(one.main().textContent).not.toContain("No project pushes with it");
  } finally {
    await one.close();
  }
});

test("Remove can pick a login checked since another Paseo last refused it", async () => {
  const github = [
    fakeGithub("@ann"),
    fakeGithub("@bo", true, 4, on("Studio", false, true), {
      ...on("Loft"),
      at: new Date().toISOString(),
    }),
  ];
  const one = await openAccounts({ github });
  one.githubActs.uses = {
    machines: [{ ...fakeMachine("Loft", ["ann", "bo"]), also: ["Studio"] }],
    done: true,
  };

  try {
    await atLogin(one, "@ann");
    await press("Remove");
    await expect.poll(() => words("select[data-next]")).toContain("@bo");
    expect(need("select[data-next]")).toHaveProperty("value", "bo");
    expect(button("Remove from Loft").matches(":disabled")).toBe(false);
  } finally {
    await one.close();
  }
});

test("an ended login on silent Studio does not end the login on Loft", async () => {
  const now = Date.now();
  const github = [
    fakeGithub(
      "@ann",
      true,
      4,
      { ...on("Loft"), expires: now + 10 * 86400000 },
      { ...on("Studio", true, true), expires: now - 1 },
    ),
  ];
  const one = await openAccounts({ github });
  try {
    await one.atList();
    for (const name of ["@ann", "GitHub"]) {
      if (name === "GitHub") await atLogin(one, "@ann");
      const row = one.rowOf(name).textContent;

      expect.soft(row).toContain("Studio");
      expect.soft(row).toContain("Sign in again");
      expect.soft(row).not.toContain("Ended");
      expect.soft(row).not.toContain("Loft");
    }

    expect(words('[data-github-place=""]')).toContain("Works");
    expect(words('[data-github-place="Studio"]')).toContain("Ended");
    expect(one.main().textContent).toContain("Sign in again on Studio");
  } finally {
    await one.close();
  }
});

test("the age tick updates an open login page when its last machine expires", async () => {
  const loft = on("Loft");
  const now = Date.parse(loft.at) + 240000;
  const github = [fakeGithub("@ann", true, 4, { ...loft, expires: now + 60000 })];

  const one = await openAccounts({ github });
  const time = vi.spyOn(Date, "now");
  try {
    await atLogin(one, "@ann");
    const head = () => one.rowOf("GitHub").textContent;
    await expect.poll(head).toContain("Works");

    time.mockReturnValue(now + 120000);
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(head).toContain("6 min ago");

    expect(head()).toContain("Ended");
    expect(words('[data-github-place=""]')).toContain("Ended");
    expect(one.main().textContent).not.toContain("Works");
  } finally {
    time.mockRestore();
    await one.close();
  }
});
