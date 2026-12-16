import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";

import { readLeadHost } from "@/paseo/hosts";
import { setChat } from "@/shell/state";

import { leg, mission, openMission } from "./mission-screen";

// The brief names the host its mission's lead runs on, by Paseo's name for it (the human, 12-16: "show where the service
// is, use the name from paseo"): this Paseo's own name for a lead here; another host's label, else its address, for a
// lead there; nothing when Paseo's hosts could not be read.

/** A host the daemon reaches, online, as listHosts lists it. */
const summary = (id: string, label: string | null, target: string) => ({
  registrationId: id,
  serverId: `srv-${id}`,
  label,
  source: { id: "owner", key: "k" },
  metadata: {},
  enabled: true,
  status: "online",
  targetDescription: target,
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
});

const listHosts = () =>
  JSON.parse(
    JSON.stringify({
      self: { serverId: "srv-self", label: "home" },
      hosts: [summary("h1", "studio", "ssh://studio"), summary("h2", null, "ssh://box.example")],
    }),
  );

/** A lead of mission/far, as its host's daemon lists it. */
const farLead = {
  agent: {
    id: "lead-far",
    title: "m: mission/far",
    status: "running",
    provider: "claude",
    workspaceId: "rw1",
    cwd: "/srv/repo",
    createdAt: "2026-12-16T08:00:00Z",
    updatedAt: "2026-12-16T08:00:00Z",
    requiresAttention: false,
    labels: { role: "lead", project: "mission", mission: "far" },
    pendingPermissions: [],
  },
  project: { projectName: "mission" },
};

const open = async (slug: string, given: Omit<Parameters<typeof openMission>[1], "missions">) => {
  const screen = await openMission(`/m/mission/${slug}`, {
    missions: [mission(slug, [leg("build", "now")])],
    ...given,
  });
  onTestFinished(() => screen.close());
  await act(() => screen.tab.run(setChat, { input: false }));

  const facts = () => screen.element.querySelector("[data-facts]");
  await expect
    .poll(() => screen.element.querySelector("[data-brief-foot]")?.textContent, { timeout: 10_000 })
    .toMatch(/lead/i);

  const texts = (tag: string) =>
    [...(facts()?.querySelectorAll(tag) ?? [])].map((one) => one.textContent?.trim());

  const read = async () => {
    const answer = { got: {} };
    await act(async () => {
      answer.got = await screen.tab.run(readLeadHost, { input: { project: "mission", slug } });
    });
    return answer.got;
  };
  return { ...screen, texts, read };
};

test("a lead here: the Host is this Paseo's own name, after the Type", async () => {
  const screen = await open("near", { leads: { near: "running" }, calls: { listHosts } });
  expect(await screen.read()).toEqual({ kind: "here" });
  await expect.poll(() => screen.texts("dt")).toEqual(["Type", "Host"]);
  expect(screen.texts("dd")).toEqual(["Until done", "home"]);
});

test("a lead on another host: each online host is read, and the Host is that host's address when it has no label", async () => {
  const screen = await open("far", {
    calls: { listHosts },
    onHosts: {
      "srv-h1": { spaces: [], entries: [] },
      "srv-h2": { spaces: [], entries: [farLead] },
    },
  });
  expect(await screen.read()).toEqual({ kind: "read", hosts: 2 });
  await expect.poll(() => screen.texts("dd")).toEqual(["Until done", "ssh://box.example"]);
});

test("Paseo's hosts not read: no Host, the read says why", async () => {
  const screen = await open("near", { leads: { near: "running" } });
  expect(await screen.read()).toEqual({ kind: "failed", error: expect.stringMatching(/listHosts/) });
  expect(screen.texts("dt")).toEqual(["Type"]);
});
