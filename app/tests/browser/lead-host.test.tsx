import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";

import { loadHosts } from "@/paseo/hosts";
import { setChat } from "@/shell/state";

import { leg, mission, openMission } from "./mission-screen";

// The brief names the host its mission's lead runs on, by Paseo's name for it (the human, 12-16: "show where the service
// is, use the name from paseo"): this Paseo's own name for a lead here; another host's label, else its address, for a
// lead there, as its live row names its host; nothing when Paseo's hosts could not be read.

const listHosts = () =>
  JSON.parse(JSON.stringify({ self: { serverId: "srv-self", label: "home" }, hosts: [] }));

const open = async (slug: string, given: Omit<Parameters<typeof openMission>[1], "missions">) => {
  const screen = await openMission(`/m/mission/${slug}`, {
    missions: [mission(slug, [leg("build", "now")])],
    ...given,
  });
  onTestFinished(() => screen.close());
  await act(() => screen.tab.run(setChat, { input: false }));

  const facts = () => screen.element.querySelector("[data-facts]");
  await expect
    .poll(() => screen.element.querySelector("[data-admin]")?.textContent, { timeout: 10_000 })
    .toContain("Actions");

  const texts = (tag: string) =>
    [...(facts()?.querySelectorAll(tag) ?? [])].map((one) => one.textContent?.trim());

  const read = async () => {
    const answer = { got: {} };
    await act(async () => {
      answer.got = await screen.tab.run(loadHosts, { input: {} });
    });
    return answer.got;
  };
  return { ...screen, texts, read };
};

test("a lead here: the Host is this Paseo's own name, after the Type", async () => {
  const screen = await open("near", { leads: { near: "running" }, calls: { listHosts } });
  expect(await screen.read()).toMatchObject({ kind: "listed" });
  await expect.poll(() => screen.texts("dt")).toEqual(["Type", "Host"]);
  expect(screen.texts("dd")).toEqual(["Until done", "home"]);
  await expect
    .poll(() => screen.element.querySelector("[data-worktree]")?.textContent)
    .toContain("Make a worktree");
});

test("a lead on a linked host: the Host is that host's name, from its live row, with no read of the host", async () => {
  const screen = await open("far", { farLeads: { far: "running" } });
  await expect.poll(() => screen.texts("dd")).toEqual(["Until done", "far"]);
  await expect.poll(() => screen.element.textContent).toContain("Mission page");
  expect(screen.element.querySelector("[data-worktree]")).toBeNull();
});

test("Paseo's hosts not read: no Host, the read says why", async () => {
  const screen = await open("near", { leads: { near: "running" } });
  expect(await screen.read()).toEqual({
    kind: "failed",
    error: expect.stringMatching(/listHosts/),
  });
  expect(screen.texts("dt")).toEqual(["Type"]);
});

test("a ledger host keeps the Home worktree action hidden while the linked lead is away", async () => {
  const screen = await openMission("/m/mission/away", {
    missions: [{ ...mission("away", [leg("build", "now")]), host: "Away" }],
  });
  onTestFinished(() => screen.close());
  await act(() => screen.tab.run(setChat, { input: false }));
  await expect.poll(() => screen.element.textContent).toContain("Mission page");
  expect(screen.element.querySelector("[data-worktree]")).toBeNull();
});
