import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { cli } from "@/paseo/profile-cli.server";
import { loadModels } from "@/paseo/tune";
import { routeTree } from "@/routes";

import { fakeLink, joining, loginsNow } from "./paseo-side";

// How often the app reads (bugee's sweep of live 0543: getDaemonConfig 128 times, accounts.book 25). A move from one
// login to the next stays on the place, so it reads nothing again; a provider whose models do not read is not asked
// again by every chat that warms, only when its picker opens.

const answers = new Map<string, unknown>([
  ["getLastServerInfoMessage", { serverId: "home" }],
  ["listHosts", { hosts: [] }],
  ["getProvidersSnapshot", { entries: [] }],
  ["getDaemonConfig", { config: { providers: {} } }],
  ["listProviderModels", { models: [], error: null, fetchedAt: "" }],
]);

/** A server whose daemon counts each call by its method; listProviderModels fails when told. */
async function counted({ modelsFail = false } = {}) {
  const calls: Record<string, number> = {};
  const fake = fakeLink([], false, {
    call: async (method) => {
      calls[method] = (calls[method] ?? 0) + 1;

      if (method === "listProviderModels" && modelsFail) throw new Error("no models");
      return answers.get(method) ?? null;
    },
  });
  const run = async () => ({ code: 0, out: "{}" });
  const { starting, live } = await joining(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  });
  return { starting, live, calls };
}

test("Accounts, then three logins and back: the logins and the harnesses are read once, not once a click", async () => {
  loginsNow.reads = 0;
  const { starting, live, calls } = await counted();
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/accounts"] }),
    context: { scope: starting },
  });
  try {
    await router.load();
    await expect.poll(() => loginsNow.reads).toBe(1);
    for (const to of ["/accounts/a", "/accounts/b", "/accounts/c", "/accounts"]) {
      await router.navigate({ to });
    }
    await new Promise((done) => setTimeout(done, 300));
    // one read of the profiles (home and hosts) and one of the logins: nothing more for the clicks
    expect({ book: loginsNow.reads, config: calls.getDaemonConfig }).toEqual({
      book: 1,
      config: 2,
    });
  } finally {
    await live.close();
  }
});

test("a provider whose models do not read is asked once by the warm reads; an open picker asks again", async () => {
  const { live, calls } = await counted({ modelsFail: true });
  try {
    const input = { provider: "claude", cwd: "/w" };
    const first = await live.run(loadModels, { input });
    expect(first.kind).toBe("failed");
    for (let one = 0; one < 4; one++) {
      expect(await live.run(loadModels, { input })).toEqual({ kind: "failed", error: "no models" });
    }
    expect(calls.getDaemonConfig).toBe(1);

    expect((await live.run(loadModels, { input: { ...input, again: true } })).kind).toBe("failed");
    expect(calls.getDaemonConfig).toBe(2);
  } finally {
    await live.close();
  }
});
