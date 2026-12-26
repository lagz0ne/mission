import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, onTestFinished, test } from "vite-plus/test";

import type { GithubRow } from "@/paseo/github";
import { githubWords } from "@/paseo/github-acts";
import type { GithubMachine, GithubPlace } from "@/paseo/github-contract";

const machine: GithubMachine = {
  server: "",
  serverName: "Studio",
  also: ["second"],
  state: "read",
  logins: ["ann", "bo"],
  active: "ann",
  pushes: ["shop"],
};

const place: GithubPlace = { server: "", serverName: "Studio", at: "", works: true };

const login = (name: string, one: GithubPlace): GithubRow => ({
  name,
  places: [one],
  end: one.works === null ? "Not checked" : one.works ? "Works" : "Sign in again",
  at: NaN,
  where: "",
  note: "",
  silent: !!one.silent,
});

async function wordsOf() {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  onTestFinished(async () => {
    await scope.close();
  });
  return scope.resolve(githubWords);
}

test("Remove only preselects a replacement checked on this machine, including its other Paseo", async () => {
  const words = await wordsOf();
  const draft = { open: true, login: "@ann", ticks: null, next: {}, began: false, why: "" };
  const plan = (...others: GithubRow[]) =>
    words.plan(draft, { machines: [machine], done: true }, [login("@ann", place), ...others]);

  for (const rows of [
    [],
    [login("@bo", { ...place, works: null })],
    [login("@bo", { ...place, silent: true })],
    [login("@bo", { ...place, server: "second", works: false })],
    [login("@bo", { ...place, server: "elsewhere" })],
  ]) {
    expect.soft(plan(...rows)[0]?.next).toBe("");
    expect.soft(words.held(plan(...rows))).toBe("next");
  }

  expect(plan(login("@bo", { ...place, server: "second" }))[0]?.next).toBe("bo");
  expect(plan(login("@bo", place))[0]?.next).toBe("bo");
});

test("a missing GitHub usage answer stays unknown, even with a previous push on record", async () => {
  const words = await wordsOf();
  const quiet = { ...machine, state: "silent" as const };

  expect.soft(words.pushesAs(quiet, "@ann")).toBe(false);
  expect
    .soft(words.on({ machines: [], done: true }, [place]).map((one) => one.state))
    .toEqual(["silent"]);
  expect
    .soft(words.on({ machines: [], done: false }, [place]).map((one) => one.state))
    .toEqual(["reading"]);

  expect(
    words.on({ machines: [machine], done: true }, [place, { ...place, server: "second" }]),
  ).toEqual([machine]);
  expect(words.pushesAs(machine, "@ann")).toBe(true);
});

test("Pushes includes machines outside the cached row, except a switched-off server", async () => {
  const words = await wordsOf();
  const loft = { ...machine, server: "loft", serverName: "Loft", active: "bo", also: [] };
  const cached = { ...place, server: "loft", serverName: "Loft" };

  for (const state of ["reading", "silent", "read"] as const) {
    const studio = { ...machine, state };
    const uses = { machines: [loft, studio], done: state !== "reading" };
    expect.soft(words.on(uses, [cached])).toContainEqual(studio);
  }

  const off = { machines: [machine], done: true, off: ["loft"] };
  expect(words.on(off, [place, cached])).toEqual([machine]);
});

test("a refused replacement cannot survive in a draft, even through a second Paseo", async () => {
  const words = await wordsOf();
  const draft = {
    open: true,
    login: "@ann",
    ticks: null,
    next: { "": "bo" },
    began: false,
    why: "",
  };
  const plan = (works: boolean | null) =>
    words.plan(draft, { machines: [machine], done: true }, [
      login("@ann", place),
      login("@Bo", { ...place, server: "second", works }),
    ]);

  expect.soft(plan(false)[0]?.next).toBe("");
  expect.soft(words.held(plan(false))).toBe("next");
  expect(words.held(plan(null))).toBe("");
  expect(words.held(plan(true))).toBe("");
});

test("Remove compares the newest definite checks on one machine in either order", async () => {
  const words = await wordsOf();
  const draft = { open: true, login: "@ann", ticks: null, next: {}, began: false, why: "" };
  const earlier = "2026-12-25T15:00:00Z";
  const later = "2026-12-26T15:00:00Z";
  const refused = { ...place, works: false, at: earlier, server: "second", silent: true as const };
  const good = { ...place, at: later };

  const plan = (...places: GithubPlace[]) =>
    words.plan(draft, { machines: [machine], done: true }, [
      login("@ann", place),
      { ...login("@Bo", place), places },
    ])[0]?.others[0]?.works;

  expect.soft(plan(refused, good)).toBe(true);
  expect.soft(plan(good, refused)).toBe(true);
  expect(plan({ ...good, at: earlier }, { ...refused, at: later })).toBe(false);
  expect(plan(refused, { ...good, works: null })).toBe(false);
  expect(plan(good, { ...refused, at: later })).toBe(false);
});
