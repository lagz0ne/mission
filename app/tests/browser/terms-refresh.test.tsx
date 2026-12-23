import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { loadHosts } from "@/paseo/hosts";
import { liveTerms, loadAll } from "@/terms/terms";

import { fakeLink, joined } from "./paseo-side";

test("a refresh updates each host in place even before the other hosts answer", async () => {
  const hosts = ["fast", "slow"].map((serverId) => ({ serverId, enabled: true, status: "online" }));
  let slow = Promise.withResolvers<void>();
  let round = 1;
  const fake = fakeLink([], false, {
    call: async (method, _args, server = "home") => {
      if (method === "listHosts") return { self: { label: "Home" }, hosts };
      if (method !== "listTerminals") throw new Error(method);
      if (server === "slow") await slow.promise;
      if (server === "slow" && round === 3) throw new Error("slow is offline");
      return { terminals: [{ id: server, name: server + round }] };
    },
  });
  const tab = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const rows = () => tab.resolve(liveTerms).terms.map((term) => term.name);

  try {
    expect(await tab.run(loadHosts, { input: {} })).toMatchObject({ kind: "listed", count: 2 });
    const first = tab.run(loadAll, { input: {} });
    await expect.poll(rows).toEqual(["home1", "fast1"]);
    slow.resolve();
    expect(await first).toEqual({ kind: "read", count: 3 });
    expect(rows()).toEqual(["home1", "fast1", "slow1"]);

    round++;
    slow = Promise.withResolvers<void>();
    const refresh = tab.run(loadAll, { input: {} });
    await expect.poll(rows).toContain("fast2");
    await expect.poll(rows).toContain("home2");
    expect.soft(rows()).toEqual(["home2", "fast2", "slow1"]);
    slow.resolve();
    expect(await refresh).toEqual({ kind: "read", count: 3 });
    expect(rows()).toEqual(["home2", "fast2", "slow2"]);

    round++;
    expect(await tab.run(loadAll, { input: {} })).toEqual({ kind: "read", count: 3 });
    expect(tab.resolve(liveTerms).error).toBe("slow is offline");
    expect(rows()).toEqual(["home3", "fast3", "slow2"]);

    round++;
    slow = Promise.withResolvers<void>();
    const recovery = tab.run(loadAll, { input: {} });
    await expect.poll(rows).toContain("home4");
    expect.soft(tab.resolve(liveTerms).error).toBe("slow is offline");
    slow.resolve();
    expect(await recovery).toEqual({ kind: "read", count: 3 });
    expect(tab.resolve(liveTerms).error).toBe("");
    expect(rows()).toEqual(["home4", "fast4", "slow4"]);
  } finally {
    slow.resolve();
    await tab.close();
  }
});
